# Environment Variables Template
# Copy this to .env.local for local development

# AI & Content Generation
GEMINI_API_KEY=your-gemini-api-key-here
UNSPLASH_ACCESS_KEY=your-unsplash-access-key-here

# LinkedIn OAuth Configuration
LINKEDIN_CLIENT_ID=your-linkedin-client-id-here
LINKEDIN_CLIENT_SECRET=your-linkedin-client-secret-here
LINKEDIN_REDIRECT_URI=http://localhost:3000/api/auth/linkedin/callback

# For Production (Vercel), update the redirect URI to:
# LINKEDIN_REDIRECT_URI=https://your-domain.vercel.app/api/auth/linkedin/callback

# Database (Supabase)
NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-supabase-anon-key-here

# Supabase server-side (Instagram token store + Instagram log writes)
# NEVER expose this key to the browser and never prefix it with NEXT_PUBLIC_
SUPABASE_SERVICE_ROLE_KEY=your-supabase-service-role-key-here

# Instagram Auto-Publishing (Instagram API with Unified Login)
# Server-side only - do NOT prefix these with NEXT_PUBLIC_
# Meta App ID + App Secret come from App settings -> Basic (NOT the Instagram app ID)
META_APP_ID=your-meta-app-id-here
META_APP_SECRET=your-meta-app-secret-here
# Configuration ID from "API setup with Unified login" (Facebook Login for Business)
FB_LOGIN_CONFIG_ID=your-login-config-id-here
INSTAGRAM_REDIRECT_URI=https://your-domain.vercel.app/api/auth/instagram/callback
INSTAGRAM_API_VERSION=v27.0
IMGBB_API_KEY=your-imgbb-api-key-here
# Optional: choose one account when multiple Instagram accounts are assigned to the token
# INSTAGRAM_USERNAME=your-instagram-username
# Optional static fallback only when the Supabase token store is not used
# INSTAGRAM_ACCESS_TOKEN=your-system-user-access-token-here
# INSTAGRAM_USER_ID=your-ig-professional-account-id-here

# LinkedIn Posting (Optional)
LINKEDIN_ACCESS_TOKEN=your-linkedin-access-token-here
LINKEDIN_USER_ID=your-linkedin-user-id-here

# Publish Approval Gate (Twilio voice call) — see PUBLISH_APPROVALS_SETUP.md
# Server-side only. NEVER expose these to the browser.
TWILIO_ACCOUNT_SID=your-twilio-account-sid-here
TWILIO_AUTH_TOKEN=your-twilio-auth-token-here
TWILIO_FROM_NUMBER=+10000000000
APPROVER_PHONE_NUMBER=+910000000000
APPROVAL_PHRASE=publish article now
CRON_SECRET=your-random-32-plus-char-secret-here
GITHUB_DISPATCH_TOKEN=your-fine-grained-pat-here
GITHUB_REPO=gnanamuthugm/ai-article-publisher
# Optional: overrides the origin used in TwiML URLs (defaults to request host)
# APP_BASE_URL=https://ai-article-publisher.vercel.app

# Blog Configuration
BLOG_BASE_URL=http://localhost:3000
NEXT_PUBLIC_BLOG_NAME=CCAIP Daily
