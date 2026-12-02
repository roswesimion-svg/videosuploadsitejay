1. Run schema.sql in Supabase SQL editor. Create storage buckets: `previews` (public), `videos` (private).
2. cp .env.example .env and fill it. 3. npm install && npm start
4. Site: / · Admin: /admin.html · M-Pesa callback: BASE_URL/api/mpesa/callback/CALLBACK_SECRET
Deploy on Render/Railway (needs a persistent Node server).
IntaSend: in the dashboard set webhook URL to BASE_URL/api/intasend/webhook with the same challenge as INTASEND_CHALLENGE. Set INTASEND_ENV=live for live keys (same env names as your creatorssupport site).
