require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const { createApp } = require('./app');
const app = createApp({
  createClient,
  url: process.env.SUPABASE_URL,
  key: process.env.SUPABASE_PUBLISHABLE_KEY,
  // Server only. Used for admin account actions after the admin check passes.
  serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY
});
const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`SubletCampus server is running at http://localhost:${port}`);
});
