// Browser Supabase client: publishable key only (the secret key never reaches the frontend).
// supabase-js keeps the session in localStorage and refreshes the access token itself.
import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY

if (!url || !key) {
  throw new Error(
    'Missing VITE_SUPABASE_URL or VITE_SUPABASE_PUBLISHABLE_KEY in .env',
  )
}

export const supabase = createClient(url, key)
