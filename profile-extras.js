// Profile photo and optional details, shared by account.html and match.html.
// Needs migration 006. Without it, available stays false and pages hide the extras.
(function () {
    'use strict';

    const bucket = 'profile-photos';
    const maxBytes = 5 * 1024 * 1024;
    const photoSide = 800;
    const urlLifetime = 900;
    const acceptedTypes = ['image/jpeg', 'image/png', 'image/webp'];

    const studyHabits = { quiet: 'Quiet study at home', music: 'Studies with music', outside: 'Studies outside the flat' };
    const cookingLabels = { often: 'Cooks often', sometimes: 'Cooks sometimes', rarely: 'Rarely cooks' };

    function create({ client, account }) {
        const urlCache = new Map();
        const state = { available: false, details: null };

        function missingFunction(error) {
            return error?.code === 'PGRST202' || error?.code === '42883';
        }

        async function rpc(name, args = {}) {
            const { data, error } = await client.rpc(name, args);
            if (error) throw error;
            return data;
        }

        async function load() {
            try {
                const details = await rpc('my_profile_details');
                state.available = Boolean(details && typeof details === 'object');
                state.details = state.available ? details : null;
            } catch (error) {
                if (!missingFunction(error)) throw error;
                state.available = false;
                state.details = null;
            }
            return state.details;
        }

        async function save(data) {
            state.details = await rpc('save_profile_details', { p_data: data });
            return state.details;
        }

        async function photoUrl(path) {
            if (!path) return null;
            const cached = urlCache.get(path);
            if (cached && cached.expires > Date.now()) return cached.url;
            const { data, error } = await client.storage.from(bucket).createSignedUrl(path, urlLifetime);
            if (error || !data?.signedUrl) return null;
            urlCache.set(path, { url: data.signedUrl, expires: Date.now() + (urlLifetime - 60) * 1000 });
            return data.signedUrl;
        }

        // Square crop, re-encoded as JPEG. Drawing to a canvas drops EXIF and location data.
        async function preparePhoto(file) {
            if (!file || !acceptedTypes.includes(file.type)) throw new Error('Choose a JPEG, PNG or WebP photo.');
            if (file.size > maxBytes) throw new Error('Choose a photo under 5 MB.');
            const bitmap = await createImageBitmap(file);
            const side = Math.min(bitmap.width, bitmap.height);
            const size = Math.min(photoSide, side);
            const canvas = document.createElement('canvas');
            canvas.width = size;
            canvas.height = size;
            const context = canvas.getContext('2d');
            context.fillStyle = '#fff';
            context.fillRect(0, 0, size, size);
            context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
            bitmap.close?.();
            const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85));
            if (!blob) throw new Error('This photo could not be read. Try another file.');
            if (blob.size > maxBytes) throw new Error('This photo is too large after resizing. Try another file.');
            return blob;
        }

        async function removeFile(path) {
            if (path) await client.storage.from(bucket).remove([path]);
        }

        async function uploadPhoto(file) {
            const blob = await preparePhoto(file);
            const path = `${account.user_id}/${crypto.randomUUID()}.jpg`;
            const { error } = await client.storage.from(bucket).upload(path, blob, { contentType: 'image/jpeg', upsert: false });
            if (error) throw error;
            let previous;
            try {
                previous = await rpc('set_profile_photo', { p_path: path });
            } catch (error) {
                await removeFile(path);
                throw error;
            }
            await removeFile(previous);
            state.details = { ...(state.details || {}), photo_path: path };
            return path;
        }

        async function removePhoto() {
            const previous = await rpc('set_profile_photo', { p_path: null });
            await removeFile(previous);
            state.details = { ...(state.details || {}), photo_path: null };
        }

        // Round photo, or the first letter of the name when there is none.
        function avatar(name, path, className = 'roommate-avatar') {
            const holder = document.createElement('span');
            holder.className = className;
            holder.setAttribute('aria-hidden', 'true');
            holder.textContent = (String(name || '').trim().slice(0, 1) || 'S').toUpperCase();
            if (path) {
                photoUrl(path).then(url => {
                    if (!url) return;
                    const image = new Image();
                    image.alt = '';
                    image.decoding = 'async';
                    image.onload = () => {
                        holder.textContent = '';
                        holder.classList.add('has-photo');
                        holder.append(image);
                    };
                    image.src = url;
                });
            }
            return holder;
        }

        // Extra completion checks for helpers.completion. href says where to fix each one.
        function extraChecks(onAccountPage) {
            if (!state.available) return [];
            const details = state.details || {};
            const detailsPage = onAccountPage ? 'match.html#' : '#';
            return [
                { key: 'profile_photo', label: 'Profile photo', href: onAccountPage ? '#profilePhoto' : 'account.html#profilePhoto', done: () => Boolean(details.photo_path) },
                { key: 'languages', label: 'Languages', href: detailsPage + 'languages', done: () => (details.languages || []).length > 0 },
                { key: 'interests', label: 'Interests', href: detailsPage + 'interests', done: () => (details.interests || []).length > 0 },
                { key: 'looking_for', label: 'What you look for in a roommate', href: detailsPage + 'looking_for', done: () => String(details.looking_for || '').trim().length > 0 }
            ];
        }

        return { state, load, save, photoUrl, uploadPhoto, removePhoto, avatar, extraChecks, missingFunction };
    }

    // Splits "Kazakh, Russian" into clean labels.
    function parseList(text, max) {
        const seen = new Set();
        const result = [];
        for (const part of String(text || '').split(',')) {
            const label = part.trim().slice(0, 30);
            if (label && !seen.has(label.toLowerCase())) {
                seen.add(label.toLowerCase());
                result.push(label);
            }
        }
        return result.slice(0, max);
    }

    window.SubletProfile = { create, parseList, studyHabits, cookingLabels, maxBytes };
})();
