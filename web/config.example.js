// Copy this file to config.js and fill in your Supabase project values
// (Supabase dashboard > Project Settings > API).
//
// These two values are PUBLIC by design: the anon key only works within the
// Row Level Security rules in supabase/schema.sql. Never put the service_role
// key or the Anthropic API key here. They belong only on the server.
//
// Without config.js the app runs in local demo mode (browser storage, no sign-in).
window.MUNAWIB_CONFIG = {
  supabaseUrl: 'https://YOUR-PROJECT-REF.supabase.co',
  supabaseAnonKey: 'YOUR-ANON-PUBLIC-KEY',
  aiFunction: 'munawib-ai'
};
