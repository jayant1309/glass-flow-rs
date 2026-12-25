# Glass Flow Supabase Cloud Sync Setup

1. Create a free project at https://supabase.com.
2. Open **SQL Editor**, paste [`schema.sql`](./schema.sql), and run it.
3. Open **Project Settings → API** and copy:
   - **Project URL** (`https://<project-ref>.supabase.co`)
   - **anon public key**
4. Optionally disable email confirmation during dev (**Authentication → Providers → Email → Confirm email**) so new accounts can sync immediately.
5. Paste the Project URL and anon key inside **Glass Flow → Settings → Glass Account & Cloud Sync** (on Android or Desktop), then create an account or sign in.

## Optional: Bake Defaults Into Releases
Set `GLASS_SUPABASE_URL` and `GLASS_SUPABASE_ANON_KEY` at compile time or runtime so users only need Email + Password.
