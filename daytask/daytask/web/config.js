// Fill in from Supabase: Project Settings -> API.
// The anon key is meant to be public; row-level security in supabase/schema.sql protects the data.

// The real app. Keep this block first: .github/workflows/deploy-skylight.yml deploys to the first project here.
const LIVE = {
  site: 'https://daytask-e5q.pages.dev',
  otherSite: 'https://staging.daytask-e5q.pages.dev', // the switch in Settings, Account; only shown on `site` itself
  supabaseUrl: 'https://mlxotsbvtryqyzuxwyul.supabase.co',
  supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1seG90c2J2dHJ5cXl6dXh3eXVsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM1OTE2MDksImV4cCI6MjEwOTE2NzYwOX0.YdLM-anEgEI8VhkemylNUrVXn3o6G8_NOhaVVljrn1Q',
};

// The staging copy, for trying changes out: its own project, with test data only.
const STAGING = {
  staging: true,
  site: 'https://staging.daytask-e5q.pages.dev',
  otherSite: 'https://daytask-e5q.pages.dev',
  supabaseUrl: 'https://qfqlfyqdwcnobdpsricf.supabase.co',
  supabaseAnonKey: 'sb_publishable_UL5OwCY9aH4NHycKSPcmMA_x47uH2qW',
};

// The address decides, not the branch, so this file is the same everywhere and merging staging into
// main can't point the real app at test data. Only an address starting with "staging." is staging.
export const configFor = (hostname) => (/^staging\./.test(hostname || '') ? STAGING : LIVE);
export const DAYTASK_CONFIG = configFor(globalThis.location?.hostname);
