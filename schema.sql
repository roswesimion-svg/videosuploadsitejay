create extension if not exists pgcrypto;
create table videos(id uuid primary key default gen_random_uuid(),title text not null,description text,category text,price_usd numeric(8,2) not null,duration text,video_path text,preview_path text,thumb_path text,featured bool default false,status text default 'published',publish_at timestamptz default now(),created_at timestamptz default now());
create table orders(id uuid primary key default gen_random_uuid(),video_id uuid references videos on delete set null,amount_usd numeric(8,2),amount_local numeric(10,2),currency text,phone text,email text,method text,status text default 'pending',checkout_id text,receipt text,fail_reason text,created_at timestamptz default now());
create table access_grants(id uuid primary key default gen_random_uuid(),order_id uuid references orders,video_id uuid references videos,token text unique,revoked bool default false,created_at timestamptz default now());
create table registration_requests(id uuid primary key default gen_random_uuid(),name text,email text,status text default 'pending',created_at timestamptz default now());
create table site_settings(key text primary key,value text);
create table audit_logs(id uuid primary key default gen_random_uuid(),action text,detail jsonb,created_at timestamptz default now());
insert into site_settings values('usd_kes','129'),('hero_title','Watch. Pay. Enjoy.'),('hero_sub','Unlock exclusive videos instantly.'),('hero_video','');
alter table videos enable row level security;alter table orders enable row level security;alter table access_grants enable row level security;alter table registration_requests enable row level security;alter table site_settings enable row level security;alter table audit_logs enable row level security;
-- Storage: create bucket "previews" (public) and "videos" (private) in Supabase dashboard.
alter table orders add column promo text;
create table promos(id uuid primary key default gen_random_uuid(),code text unique not null,percent int not null,active bool default true,created_at timestamptz default now());
create table copyright_claims(id uuid primary key default gen_random_uuid(),video_id uuid references videos on delete set null,email text,details text,status text default 'open',created_at timestamptz default now());
create table hits(id bigserial primary key,country text,created_at timestamptz default now());
alter table promos enable row level security;alter table copyright_claims enable row level security;alter table hits enable row level security;
insert into site_settings values('methods','mpesa,card'),('min_price','1');
create table categories(id uuid primary key default gen_random_uuid(),name text unique not null,created_at timestamptz default now());
alter table categories enable row level security;
insert into categories(name) values('Entertainment'),('Education'),('Fitness'),('Music'),('Gaming'),('Travel'),('Comedy'),('Lifestyle'),('Adult');
