'use strict';
// Admin account actions that need the Supabase service key: suspend, ban,
// unban and delete. Sign-out and new sign-in codes also run here so every
// account action has one path.
//
// Each request:
//   1. reads the admin's bearer token and checks it with Supabase,
//   2. asks the database (admin_whoami) whether that user is an admin,
//   3. calls admin_prepare_account_action with the admin's own token, which
//      checks again, validates the target and reason, and writes the log,
//   4. only then uses the service key.
// The service key comes from the SUPABASE_SERVICE_ROLE_KEY environment
// variable and is never sent to the browser.
const express = require('express');

const HOUR = 60 * 60 * 1000;
const BAN_DURATION = '876000h';
const PHOTO_BUCKETS = new Set(['housing-photos', 'profile-photos']);
const PHOTO_PATH = /^[0-9a-f-]{36}(\/[0-9A-Za-z_-]{1,64}){1,2}\.(jpe?g|png|webp)$/i;
const PHOTO_LINK_SECONDS = 600;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KNOWN_MESSAGES = new Set([
  'Admins only.',
  'This student was not found.',
  "Admins can't be moderated here.",
  'Type a reason for this action.',
  'Keep the reason under 1000 characters.',
  'Choose an end date between tomorrow and one year from now.',
  "Type the student's email to confirm deletion.",
  'This report was not found.',
  'Unknown account action.',
  'This student has no profile photo.',
  'This listing was not found.',
  'Choose a photo from this listing.'
]);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function clientOptions(token) {
  const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
  if (token) options.global = { headers: { Authorization: `Bearer ${token}` } };
  return options;
}

function databaseError(error, fallback) {
  if (KNOWN_MESSAGES.has(error?.message)) {
    return new HttpError(error.message === 'Admins only.' ? 403 : 400, error.message);
  }
  return new HttpError(503, fallback);
}

function createAdminRouter({ createClient, url, key, serviceKey }) {
  const router = express.Router();

  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    res.vary('Authorization');
    next();
  });

  // Steps 1 and 2: a real, signed-in admin.
  async function requireAdmin(req) {
    const match = /^Bearer ([^\s]+)$/i.exec(req.get('Authorization') || '');
    if (!match || match[1].length > 8192) throw new HttpError(401, 'Sign in as an admin.');
    const token = match[1];
    const userClient = createClient(url, key, clientOptions(token));
    const { data: userData, error: userError } = await userClient.auth.getUser(token);
    if (userError || !userData?.user || !userData.user.email_confirmed_at) {
      throw new HttpError(401, 'Sign in as an admin.');
    }
    const { data: whoami, error: adminError } = await userClient.rpc('admin_whoami');
    if (adminError) throw new HttpError(503, 'Admin access could not be checked. Try again shortly.');
    if (!whoami?.is_admin || whoami.user_id !== userData.user.id) throw new HttpError(403, 'Admins only.');
    return { userClient, admin: userData.user };
  }

  function serviceClient() {
    if (!serviceKey) throw new HttpError(503, 'Admin account actions are not set up on the server yet.');
    return createClient(url, serviceKey, clientOptions());
  }

  function targetId(req) {
    if (!UUID.test(req.params.id || '')) throw new HttpError(400, 'This student was not found.');
    return req.params.id;
  }

  function reasonFrom(req) {
    return String(req.body?.reason || '').slice(0, 1000);
  }

  // Step 3: the database checks again and writes the log entry.
  async function prepare(userClient, userId, action, extra = {}) {
    const { data, error } = await userClient.rpc('admin_prepare_account_action', {
      p_user: userId, p_action: action, p_reason: extra.reason ?? '',
      p_until: extra.until ?? null, p_confirm: extra.confirm ?? null
    });
    if (error) throw databaseError(error, 'The action could not be recorded. Nothing was changed.');
    return data;
  }

  async function noteFailure(userClient, userId, action, note) {
    try {
      await userClient.rpc('admin_note_failure', { p_user: userId, p_action: action, p_note: note });
    } catch (_) {
      // The original log entry still records the attempt.
    }
  }

  async function setBan(service, userClient, userId, action, duration) {
    const { error } = await service.auth.admin.updateUserById(userId, { ban_duration: duration });
    if (error) {
      await noteFailure(userClient, userId, action, 'Supabase Auth refused the change.');
      throw new HttpError(503, 'The change was logged but Supabase Auth refused it. Try again.');
    }
  }

  // Everything a student stored: listing photos sit two folders deep,
  // the profile photo one folder deep.
  async function listFiles(storage, bucket, prefix, depth) {
    const { data, error } = await storage.from(bucket).list(prefix, { limit: 1000 });
    if (error) throw error;
    const files = [];
    for (const entry of data || []) {
      const path = `${prefix}/${entry.name}`;
      if (entry.id) files.push(path);
      else if (depth > 1) files.push(...await listFiles(storage, bucket, path, depth - 1));
    }
    return files;
  }

  async function removeStudentFiles(service, userId) {
    for (const [bucket, depth] of [['housing-photos', 2], ['profile-photos', 1]]) {
      const files = await listFiles(service.storage, bucket, userId, depth);
      for (let start = 0; start < files.length; start += 100) {
        const { error } = await service.storage.from(bucket).remove(files.slice(start, start + 100));
        if (error) throw error;
      }
    }
  }

  function route(path, handler) {
    router.post(path, async (req, res) => {
      try {
        const context = await requireAdmin(req);
        const result = await handler(req, context);
        res.json({ status: 'success', ...result });
      } catch (error) {
        const status = error instanceof HttpError ? error.status : 503;
        const message = error instanceof HttpError ? error.message : 'The admin action failed. Try again shortly.';
        res.status(status).json({ status: 'error', message });
      }
    });
  }

  route('/users/:id/suspend', async (req, { userClient }) => {
    const userId = targetId(req);
    const service = serviceClient();
    const until = new Date(req.body?.until);
    if (Number.isNaN(until.valueOf())) throw new HttpError(400, 'Choose an end date between tomorrow and one year from now.');
    await prepare(userClient, userId, 'suspend', { reason: reasonFrom(req), until: until.toISOString() });
    const hours = Math.ceil((until.valueOf() - Date.now()) / HOUR);
    await setBan(service, userClient, userId, 'suspend', `${hours}h`);
    return { until: until.toISOString() };
  });

  route('/users/:id/ban', async (req, { userClient }) => {
    const userId = targetId(req);
    const service = serviceClient();
    await prepare(userClient, userId, 'ban', { reason: reasonFrom(req) });
    await setBan(service, userClient, userId, 'ban', BAN_DURATION);
    return {};
  });

  route('/users/:id/unban', async (req, { userClient }) => {
    const userId = targetId(req);
    const service = serviceClient();
    await prepare(userClient, userId, 'unban', { reason: reasonFrom(req) });
    await setBan(service, userClient, userId, 'unban', 'none');
    return {};
  });

  route('/users/:id/sign-out', async (req, { userClient }) => {
    await prepare(userClient, targetId(req), 'sign_out', { reason: reasonFrom(req) });
    return {};
  });

  route('/users/:id/send-code', async (req, { userClient }) => {
    const userId = targetId(req);
    const { email } = await prepare(userClient, userId, 'send_code', { reason: reasonFrom(req) });
    const publicClient = createClient(url, key, clientOptions());
    const { error } = await publicClient.auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
    if (error) {
      await noteFailure(userClient, userId, 'send_code', 'The email could not be sent.');
      throw new HttpError(503, 'The sign-in email could not be sent. Try again later.');
    }
    return {};
  });

  route('/users/:id/delete', async (req, { userClient }) => {
    const userId = targetId(req);
    const service = serviceClient();
    await prepare(userClient, userId, 'delete', { reason: reasonFrom(req), confirm: String(req.body?.confirm || '') });
    try {
      await removeStudentFiles(service, userId);
    } catch (_) {
      await noteFailure(userClient, userId, 'delete', 'Stored photos could not be removed.');
      throw new HttpError(503, 'Photos could not be removed, so the account was kept. Try again.');
    }
    const { error } = await service.auth.admin.deleteUser(userId);
    if (error) {
      await noteFailure(userClient, userId, 'delete', 'Supabase Auth refused the deletion.');
      throw new HttpError(503, 'Photos were removed but the account could not be deleted. Try again.');
    }
    return {};
  });

  // Photo removal runs here so the file is deleted as well. A file left
  // behind would count against the student's upload limit.
  async function removeFile(service, userClient, userId, bucket, path, action) {
    if (!path || !path.startsWith(`${userId}/`)) return false;
    const { error } = await service.storage.from(bucket).remove([path]);
    if (error) {
      await noteFailure(userClient, userId, action, 'The photo file could not be deleted from storage.');
      return false;
    }
    return true;
  }

  route('/users/:id/remove-photo', async (req, { userClient }) => {
    const userId = targetId(req);
    const service = serviceClient();
    const { data: previous, error } = await userClient.rpc('admin_clear_photo', { p_user: userId, p_reason: reasonFrom(req) });
    if (error) throw databaseError(error, 'The photo could not be removed. Nothing was changed.');
    const fileRemoved = await removeFile(service, userClient, userId, 'profile-photos', previous, 'remove_profile_photo');
    return { fileRemoved };
  });

  route('/listings/:id/remove-photo', async (req, { userClient }) => {
    if (!UUID.test(req.params.id || '')) throw new HttpError(400, 'This listing was not found.');
    const service = serviceClient();
    const photo = String(req.body?.photo || '');
    const { data, error } = await userClient.rpc('admin_listing_action', {
      p_listing: req.params.id, p_action: 'remove_photo', p_reason: reasonFrom(req), p_photo: photo
    });
    if (error) throw databaseError(error, 'The photo could not be removed. Nothing was changed.');
    const fileRemoved = await removeFile(service, userClient, data?.owner_id, 'housing-photos', photo, 'listing_remove_photo');
    return { listing: data, fileRemoved };
  });

  // Short-lived links so admins can look at photos in the private buckets.
  // Only paths inside a student's own folder are accepted.
  route('/photo-urls', async req => {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    if (!items.length || items.length > 50) throw new HttpError(400, 'Send between 1 and 50 photos.');
    const service = serviceClient();
    const urls = {};
    for (const item of items) {
      const bucket = String(item?.bucket || '');
      const path = String(item?.path || '');
      if (!PHOTO_BUCKETS.has(bucket) || !PHOTO_PATH.test(path)) throw new HttpError(400, 'One of the photos is not valid.');
      const { data, error } = await service.storage.from(bucket).createSignedUrl(path, PHOTO_LINK_SECONDS);
      if (!error && data?.signedUrl) urls[`${bucket}:${path}`] = data.signedUrl;
    }
    return { urls };
  });

  // Suspends the owner of a reported item, then marks the report resolved.
  route('/reports/:id/suspend', async (req, { userClient }) => {
    if (!UUID.test(req.params.id || '')) throw new HttpError(400, 'This report was not found.');
    const service = serviceClient();
    const { data: ownerId, error } = await userClient.rpc('admin_report_owner', { p_report: req.params.id });
    if (error) throw databaseError(error, 'The report could not be loaded.');
    const until = new Date(req.body?.until);
    if (Number.isNaN(until.valueOf())) throw new HttpError(400, 'Choose an end date between tomorrow and one year from now.');
    const reason = reasonFrom(req);
    await prepare(userClient, ownerId, 'suspend', { reason, until: until.toISOString() });
    await setBan(service, userClient, ownerId, 'suspend', `${Math.ceil((until.valueOf() - Date.now()) / HOUR)}h`);
    const { error: resolveError } = await userClient.rpc('admin_resolve_report', { p_report: req.params.id, p_action: 'suspended', p_reason: reason });
    if (resolveError) throw databaseError(resolveError, 'The student was suspended but the report is still open.');
    return { until: until.toISOString() };
  });

  return router;
}

module.exports = { createAdminRouter };
