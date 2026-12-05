import {emailVerification,brevoConfirmation} from './email-verification.mjs';
import {launchControls} from './postgres-launch-controls.mjs';
import {ownerSecret,loginGuard} from './security.mjs';
import {createMediaSafety,safetyConfig,postSafetyFlags} from './media-safety.mjs';
import {createOpsMetrics,backupReceipt} from './infrastructure.mjs';
import {statfsSync} from 'node:fs';
import { createAsyncPostgres, createAsyncSqlite, asyncPlan, asyncRunPlan, asyncSocial, asyncArray, serialRequests, validateAsyncData } from './async-web-db.mjs';
import { operationsPlan } from './operations-writes.mjs';
import { communityPlan } from './community-writes.mjs';
import { engagementPlan } from './engagement-writes.mjs';
import { feedQuery, feedPage } from './feed-query.mjs';
import { postPlan, rotateSessionPlan } from './core-writes.mjs';
import { resetPasswordPlan } from './session-writes.mjs';
import { registerPlan, textMessagePlan, redeemPlan, sqlitePlan } from './account-writes.mjs';
import { sqliteSocial } from './social-writes.mjs';
import { peopleQuery, friendsQuery } from './social-queries.mjs';
import { createR2, storageConfig, uploadLimits, MiB } from './cloud-storage.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { lessons as kidsLessons, publicLessons } from './kids.mjs';
import http from 'node:http';
import { testGateway, checkoutRef } from './payments.mjs';
import { staticDelivery, sendFile } from './delivery.mjs';
import { textFlags, inspectAudio } from './moderation.mjs';
import { lockStorage, checkAdminLock } from './storage-lock.mjs';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, createReadStream, statSync, existsSync, realpathSync, lstatSync } from 'node:fs';
import { join, dirname, extname, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = dirname(fileURLToPath(import.meta.url)), data = resolve(process.env.DATA_DIR || join(root, 'data'));
const cli = ['admin', 'owner'].includes(process.argv[2]);
if (process.env.DB_BACKEND && process.env.DB_BACKEND !== 'sqlite')
    throw Error('PostgreSQL runtime is not enabled. Use DB_BACKEND=sqlite until the migration and query audit are complete.');
const cloudConfig = storageConfig(), cloud = createR2(cloudConfig), limits = uploadLimits();
const stage = process.env.PLATFORM_MODE || 'local', host = process.env.HOST || '127.0.0.1', port = Number(process.env.PORT || 3000);
if (!['local', 'staging'].includes(stage) || !['127.0.0.1', '::1'].includes(host) || !Number.isInteger(port) || port < 1 || port > 65535)
    throw Error('Only loopback local/private staging is supported. Check PLATFORM_MODE, HOST and PORT.');
const configuredOrigin = process.env.PUBLIC_ORIGIN || '';
const trustMode = process.env.MEMBER_TRUST_MODE || (configuredOrigin ? 'review' : 'off');
if (!['review', 'off'].includes(trustMode))
    throw Error('Invalid MEMBER_TRUST_MODE.');
const registrationMode = process.env.REGISTRATION_MODE || (configuredOrigin ? 'closed' : 'open');
if (!['open', 'closed'].includes(registrationMode))
    throw Error('REGISTRATION_MODE must be open or closed.');
if (configuredOrigin && registrationMode === 'open' && trustMode !== 'review')
    throw Error('Hosted registration requires MEMBER_TRUST_MODE=review.');
const recoveryKey = process.env.BREVO_API_KEY || '', recoverySender = process.env.RECOVERY_EMAIL_FROM || '';
const recoveryEnabled = !!configuredOrigin && !!recoveryKey && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recoverySender);
if ((recoveryKey || recoverySender) && !recoveryEnabled)
    throw Error('Password recovery requires PUBLIC_ORIGIN, BREVO_API_KEY and a valid RECOVERY_EMAIL_FROM.');
if (configuredOrigin) {
    const origin = new URL(configuredOrigin);
    if (origin.origin !== configuredOrigin || origin.protocol !== 'https:' || process.env.SECURE_COOKIE !== '1')
        throw Error('PUBLIC_ORIGIN must be an exact HTTPS origin with SECURE_COOKIE=1.');
}
if (process.env.SECURE_COOKIE === '1' && !configuredOrigin)
    throw Error('SECURE_COOKIE requires PUBLIC_ORIGIN.');
if (stage === 'staging' && !process.env.DATA_DIR)
    throw Error('Set persistent DATA_DIR for staging.');
// Hosted upgrades must fail closed rather than silently creating a new empty account database.
if (realpathSync(root).split('/').includes('hbuilds') && !configuredOrigin)
    throw Error('Hosted service requires PUBLIC_ORIGIN and SECURE_COOKIE=1.');
if (configuredOrigin) {
    if (!process.env.DATA_DIR || !isAbsolute(process.env.DATA_DIR) || !existsSync(join(data, 'platform.sqlite')))
        throw Error('Hosted service requires an existing persistent DATA_DIR database. Migrate before deploying.');
    const rel = relative(realpathSync(root), realpathSync(data));
    if (!rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('../')))
        throw Error('Hosted DATA_DIR must be outside the release directory.');
    if (realpathSync(data).split('/').includes('hbuilds'))
        throw Error('Hosted DATA_DIR must be outside all hbuilds deployment directories.');
    if (!lstatSync(join(data, 'platform.sqlite')).isFile())
        throw Error('Invalid persistent database file.');
}
if (!process.env.PG_COMPAT_SECRET || configuredOrigin || stage !== 'local' || cli)
    throw Error('Isolated asynchronous rehearsal only');
if(!process.env.DATA_DIR || process.env.MODERATION_YAMNET_MODEL || process.env.MEDIA_STORAGE && process.env.MEDIA_STORAGE!=='local')throw Error('Isolated asynchronous rehearsal configuration required');
validateAsyncData(data);
process.umask(0o077);
if (cli)
    checkAdminLock(data);
else
    lockStorage(data, 'server');
mkdirSync(join(data, 'media'), { recursive: true });
const db = process.env.PG_ASYNC_SQLITE_CONTROL === '1' ? createAsyncSqlite(join(data, 'platform.sqlite')) : await createAsyncPostgres(process.env.PG_COMPAT_SOCKET);
const contentLanguages = new Set(['en', 'ur', 'ar', 'hi', 'bn', 'und']);
function contentLanguage(v, optional = false) { if (v == null || v === '')
    return optional ? '' : 'und'; if (!contentLanguages.has(v))
    error(400, 'Invalid content language'); return v; }
const q = async (s, ...a) => (await db.prepare(s).all(...a)), one = async (s, ...a) => (await db.prepare(s).get(...a)), run = async (s, ...a) => (await db.prepare(s).run(...a));
// Persistent reservations charge failed attempts too: no silent unlimited retry or cost bypass.
if (!cloud && (await one("SELECT 1 FROM media_objects WHERE backend='r2' LIMIT 1")))
    throw Error('Existing R2 media requires its original R2 configuration.');
// v0.8: private conversations. Voice files are separate from public post media.
mkdirSync(join(data, 'voice'), { recursive: true });
// v0.9: additive education migration.
const educator = u => ['Teacher', 'Scholar', 'Institution'].includes(u.badge);
async function courseAccess(id, u) { const s = (await one("SELECT s.*,x.name AS owner_name,x.badge AS owner_badge,COALESCE(cs.paused,0) AS paused FROM spaces s JOIN users x ON x.id=s.owner LEFT JOIN course_settings cs ON cs.space_id=s.id WHERE s.id=? AND s.type='course' AND x.status='active'", id)); if (!s || (await blocked(u.id, s.owner)) || s.paused)
    error(404, 'Course unavailable'); return s; }
const courseMember = async (id, uid) => !!(await one('SELECT 1 FROM memberships WHERE space_id=? AND user_id=?', id, uid));
function courseTeach(s, u) { if (s.owner !== u.id || !educator(u))
    error(403, 'Verified course instructor only'); }
async function courseStudy(s, u) { if (!(await courseMember(s.id, u.id)))
    error(403, 'Enroll in the course first'); }
async function courseCompletion(id, uid) { const lessons = (await one('SELECT COUNT(*) n FROM lessons WHERE space_id=?', id)).n, done = (await one('SELECT COUNT(*) n FROM progress p JOIN lessons l ON l.id=p.lesson_id WHERE l.space_id=? AND p.user_id=?', id, uid)).n, assignments = (await one('SELECT COUNT(*) n FROM course_assignments WHERE space_id=?', id)).n, graded = (await one('SELECT COUNT(*) n FROM course_assignments a JOIN course_submissions s ON s.assignment_id=a.id WHERE a.space_id=? AND s.user_id=? AND s.score*2>=a.max_score', id, uid)).n, quizzes = (await one('SELECT COUNT(*) n FROM course_quizzes WHERE space_id=?', id)).n, passed = (await one('SELECT COUNT(*) n FROM course_quizzes q JOIN course_attempts a ON a.quiz_id=q.id WHERE q.space_id=? AND a.user_id=? AND a.best>=70', id, uid)).n; return { lessons, done, assignments, graded, quizzes, passed, eligible: lessons > 0 && done === lessons && graded === assignments && passed === quizzes }; }
const setting = async (key) => (await one('SELECT value FROM settings WHERE key=?', key))?.value;
const setSetting = async (key, value) => (await run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, value));
const instant = async () => (await setting('publication')) !== 'manual';
// Screen newly created/edited text and queue audio/video for non-authoritative triage.
const isAV = k => ['short', 'video', 'audio'].includes(k);
async function recordCheck(entity, id, flags, kind = 'text') { (await run(`INSERT INTO moderation_checks(entity,entity_id,flags,audio_state,detail) VALUES(?,?,?,?,'') ON CONFLICT(entity,entity_id) DO UPDATE SET flags=excluded.flags,audio_state=excluded.audio_state,detail='',updated=CURRENT_TIMESTAMP`, entity, id, JSON.stringify(flags), isAV(kind) ? 'queued' : 'none')); }
async function attachCheck(entity, row) { const c = (await one('SELECT flags,audio_state,detail,updated FROM moderation_checks WHERE entity=? AND entity_id=?', entity, row.id)); return { ...row, screening: c ? { ...c, flags: JSON.parse(c.flags) } : null }; }
let scanning = false;
async function scanPending(id) { if (scanning)
    error(409, 'Another audio scan is running'); const p = (await one("SELECT * FROM posts WHERE id=? AND status='pending' AND kind IN ('short','video','audio')", id)); if (!p || !p.media)
    error(404, 'Pending audio/video post not found'); scanning = true; try {
    const result = await inspectStoredAudio('media/' + p.media);
    if ((await one("SELECT 1 FROM posts WHERE id=? AND status='pending' AND media=?", id, p.media))) {
        (await run(`INSERT INTO moderation_checks(entity,entity_id,flags,audio_state,detail) VALUES('post',?,?,?,?) ON CONFLICT(entity,entity_id) DO UPDATE SET audio_state=excluded.audio_state,detail=excluded.detail,updated=CURRENT_TIMESTAMP`, id, JSON.stringify(textFlags(p.body + ' ' + p.title)), result.state, result.detail));
    }
    return result;
}
finally {
    scanning = false;
} }
// Only auto-run the resource-intensive optional local model when explicitly enabled.
if (!cli && process.env.MODERATION_YAMNET_MODEL) {
    const timer = setInterval(async () => { if (scanning)
        return; const p = (await one(`SELECT p.id FROM posts p JOIN moderation_checks c ON c.entity='post' AND c.entity_id=p.id WHERE p.status='pending' AND c.audio_state='queued' ORDER BY p.id LIMIT 1`)); if (p)
        (await scanPending(p.id)).catch(() => { }); }, 5000);
    timer.unref();
}
const blocked = async (a, b) => !!(await one('SELECT 1 FROM blocks WHERE (user_id=? AND target=?) OR (user_id=? AND target=?)', a, b, b, a));
const notify = async (user, actor, kind, postId = null) => { if (user !== actor && !(await blocked(user, actor)))
    (await run('INSERT INTO notifications(user_id,actor,kind,post_id) VALUES(?,?,?,?)', user, actor, kind, postId)); };
const friendRow = async (a, b) => (await one('SELECT * FROM friends WHERE (sender=? AND recipient=?) OR (sender=? AND recipient=?)', a, b, b, a));
const friendState = async (a, b) => { const f = (await friendRow(a, b)); return !f ? 'none' : f.status === 'accepted' ? 'accepted' : f.sender === a ? 'sent' : 'received'; };
const communityVisible = uid => `(p.space_id IS NULL OR EXISTS(SELECT 1 FROM spaces cs JOIN users co ON co.id=cs.owner WHERE cs.id=p.space_id AND co.status='active' AND NOT EXISTS(SELECT 1 FROM blocks WHERE (user_id=${Number(uid)} AND target=cs.owner) OR (target=${Number(uid)} AND user_id=cs.owner)) AND (cs.type<>'course' OR NOT EXISTS(SELECT 1 FROM course_settings ce WHERE ce.space_id=cs.id AND ce.paused=1)) AND (cs.type<>'group' OR cs.privacy='public' OR cs.owner=${Number(uid)} OR EXISTS(SELECT 1 FROM memberships cm WHERE cm.space_id=cs.id AND cm.user_id=${Number(uid)}))))`;
const acceptedSQL = uid => `EXISTS(SELECT 1 FROM friends fr WHERE fr.status='accepted' AND ((fr.sender=${Number(uid)} AND fr.recipient=p.user_id) OR (fr.recipient=${Number(uid)} AND fr.sender=p.user_id)))`;
const audience = (uid) => `(${communityVisible(uid)} AND (p.user_id=${Number(uid)} OR p.visibility='public' OR (p.visibility='friends' AND ${acceptedSQL(uid)}) OR (p.visibility='followers' AND EXISTS(SELECT 1 FROM follows WHERE user_id=${Number(uid)} AND target=p.user_id))))`;
const fresh = `(p.expires IS NULL OR p.expires>unixepoch())`;
const staff = u => ['owner', 'admin', 'moderator'].includes(u?.role), manager = u => ['owner', 'admin'].includes(u?.role);
const audit = async (actor, target, action, reason) => (await run('INSERT INTO admin_audit(actor,target,action,reason) VALUES(?,?,?,?)', actor, target, action, reason));
async function transaction(fn) { return (await db.transaction(fn)); }
// One-time migration: only unreported pending owner text/photos become public.
if (!(await setting('migration_v03')))
    (await transaction(async () => { const owners = (await q("SELECT id FROM users WHERE role='owner'")); for (const o of owners) {
        const n = (await run("UPDATE posts SET status='published' WHERE user_id=? AND status='pending' AND kind IN ('text','photo') AND NOT EXISTS(SELECT 1 FROM reports WHERE post_id=posts.id)", o.id)).changes;
        if (n)
            (await audit(o.id, o.id, 'migration: publish owner posts', String(n) + ' pending text/photo posts published'));
    } (await setSetting('migration_v03', '1')); }));
const clean = (v, n = 500) => String(v ?? '').trim().slice(0, n);
const hash = p => { const salt = randomBytes(16).toString('hex'); return salt + ':' + scryptSync(p, salt, 64).toString('hex'); };
const check = (p, h) => { const [s, k] = h.split(':'); return timingSafeEqual(Buffer.from(k, 'hex'), scryptSync(p, s, 64)); };
const categories = ['Quran', 'Naat & Hamd', 'Islamic Studies', 'Arabic & Urdu', 'Education', 'Community', 'Poetry', 'General'];
const kinds = ['Student', 'Teacher', 'Scholar', 'Naat Khawan', 'Qari / Hafiz', 'Creator', 'Institution', 'Business', 'Member'];
// Only opaque, provider-issued person references are retained as digests. Never store document numbers or images.
const identityReady = async (u) => !!u?.avatar && !!(await one('SELECT 1 FROM member_identity WHERE user_id=? AND review_name=? AND review_avatar=?', u.id, u.name, u.avatar));
// A missing profile photo marks a profile incomplete, but never blocks ordinary social access.
const trustRequired = u => false;
const trustAllowed = (p, m, u) => ['/api/me', '/api/logout', '/api/login', '/api/account/security', '/api/profile', '/api/upload', '/api/verification', '/api/app-downloads', '/api/password/forgot', '/api/password/reset'].includes(p) || m === 'GET' && p === '/api/profiles/' + u.id;
// Hash bearer credentials at rest. Existing cookies stay valid through the one-time migration.
const digestToken = t => 'sha256:' + createHash('sha256').update(t).digest('hex');
if ((await setting('session_digest_v1')) !== '1')
    (await transaction(async () => {
        for (const table of ['sessions', 'kids_sessions'])
            for (const { token } of (await q(`SELECT token FROM ${table}`))) {
                if (!/^[a-f0-9]{64}$/.test(token))
                    throw Error('Unexpected legacy session format');
                (await run(`UPDATE ${table} SET token=? WHERE token=?`, digestToken(token), token));
            }
        (await setSetting('session_digest_v1', '1'));
    }));
const ownerMfa=ownerSecret(process.env.OWNER_TOTP_SECRET||'');
const controls=launchControls(db,{secret:ownerMfa,registrationMode,MiB});
await controls.initialize();
const loginAttempts=loginGuard(),dummyPassword=hash(randomBytes(32).toString('hex'));
const mediaSafetyConfig=safetyConfig(),mediaSafety=createMediaSafety(mediaSafetyConfig),opsMetrics=createOpsMetrics();
const cookieToken = r => { const t = (r.headers.cookie || '').match(/(?:^|;\s*)session=([a-f0-9]{64})(?:;|$)/)?.[1]; return t ? digestToken(t) : ''; };
const kidSession = async (r) => (await one('SELECT k.token,k.expires,p.id,p.parent,p.nickname,p.minutes FROM kids_sessions k JOIN kids_profiles p ON p.id=k.profile WHERE k.token=?', cookieToken(r)));
const rewardBalance = async (id) => (await one('SELECT COALESCE(SUM(delta),0) n FROM reward_ledger WHERE user_id=?', id)).n;
const publicUser = async (u) => u ? { id: u.id, name: u.name, email: u.email, role: u.role, kind: u.kind, bio: u.bio, badge: u.badge, avatar: u.avatar, cover: u.cover, education: u.education, location: u.location, trustMode, trustRequired: trustRequired(u), profileComplete: !!u.avatar, identityReviewed: (await identityReady(u)), supporter: !!(await one("SELECT 1 FROM reward_unlocks WHERE user_id=? AND item='supporter'", u.id)) } : null;
const error = (status, msg) => { throw Object.assign(new Error(msg), { status }); };
if (cloud) {
    const target = cloudConfig.host + '/' + cloudConfig.bucket;
    const prior = (await setting('media_r2_target'));
    if (prior && prior !== target)
        throw Error('R2 target changed; migrate objects before changing the bucket.');
    (await setSetting('media_r2_target', target));
}
let uploadSlots = 0;
async function withUpload(fn) { await controls.requireUpload(); if (uploadSlots >= 3)
    error(429, 'Uploads busy. Try again shortly.'); uploadSlots++; try {
    return await fn();
}
finally {
    uploadSlots--;
} }
async function usage(owner) { const day = Math.floor(Date.now() / 86400000) * 86400; const sum = async (sql, ...args) => (await one(sql, ...args)).n; return { memberToday: owner ? (await sum('SELECT COALESCE(SUM(size),0) n FROM media_objects WHERE owner=? AND created>=?', owner, day)) : 0, platformToday: (await sum('SELECT COALESCE(SUM(size),0) n FROM media_objects WHERE created>=?', day)), total: (await sum('SELECT COALESCE(SUM(size),0) n FROM media_objects')), legacyMedia: (await sum("SELECT COALESCE(SUM(size),0) n FROM media WHERE NOT EXISTS (SELECT 1 FROM media_objects WHERE key='media/'||media.id)")), remoteReady: (await sum("SELECT COALESCE(SUM(size),0) n FROM media_objects WHERE backend='r2' AND state='ready'")), reserved: (await sum("SELECT COALESCE(SUM(size),0) n FROM media_objects WHERE state='reserved'")) }; }
async function storeObject(key, u, b, mime, req, conversation) {
    await mediaSafety.check(b);
    await transaction(async()=>{
        const checked=await auth(req);if(!checked||checked.id!==u.id||checked.role!==u.role)error(401,'Session changed. Sign in again.');
        await controls.requireUpload(b.length);
        await asyncRunPlan(db,operationsPlan({op:'reserve-media',actor:u.id,key,size:b.length,mime,backend:cloud?'r2':'local',limits,day:Math.floor(Date.now()/86400000)*86400}));
    });
    if (cloud)
        await cloud.put(key, b, mime);
    else
        writeFileSync(join(data, key), b, { flag: 'wx', mode: 0o600 });
    const current = (await auth(req));
    if (!current || current.id !== u.id || current.role !== u.role)
        error(401, 'Session changed. Sign in again.');
    return (await asyncPlan(db, operationsPlan({ op: 'finalize-media', actor: u.id, key, conversation, role: u.role, token: cookieToken(req), now: Date.now() })));
}
async function deliverObject(req, res, key, mime) { if (!['GET', 'HEAD'].includes(req.method))
    error(405, 'Method not allowed'); const obj = (await one('SELECT * FROM media_objects WHERE key=?', key)); if (obj && obj.state !== 'ready')
    error(404, 'Media unavailable'); if (obj?.backend === 'r2')
    return await cloud.serve(req, res, key, mime, obj.size); const f = join(data, key); if (!existsSync(f))
    error(404, 'Media unavailable'); return sendFile(req, res, f, mime); }
async function inspectStoredAudio(key) { const obj = (await one('SELECT * FROM media_objects WHERE key=?', key)); if (obj?.backend !== 'r2')
    return inspectAudio(join(data, key), { worker: join(root, 'deploy', 'audio-screen.py') }); const temp = mkdtempSync(join(tmpdir(), 'platform-audio-')); try {
    const file = join(temp, 'sample');
    writeFileSync(file, await cloud.read(key, obj.size), { mode: 0o600 });
    return await inspectAudio(file, { worker: join(root, 'deploy', 'audio-screen.py') });
}
catch {
    return { state: 'unavailable', detail: 'Cloud media unavailable; manual review required.' };
}
finally {
    rmSync(temp, { recursive: true, force: true });
} }
const auth = async (r) => { const token = cookieToken(r); return token ? (await one('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>? AND u.status=\'active\'', token, Date.now())) : null; };
const session = async (res, id) => { const t = randomBytes(32).toString('hex'); (await run('INSERT INTO sessions VALUES(?,?,?)', digestToken(t), id, Date.now() + 604800000)); res.setHeader('Set-Cookie', `session=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800${process.env.SECURE_COOKIE === '1' ? '; Secure' : ''}`); };
const rotateSession = async (req,res,u,otp) => {
    const t=randomBytes(32).toString('hex');
    await transaction(async()=>{
        const current=await one('SELECT * FROM users WHERE id=?',u.id);
        if(!current||current.status!=='active'||current.role!==u.role||current.password!==u.password)error(401,'Credentials changed. Sign in again.');
        await controls.consumeOwnerCode(current,otp);
        await asyncRunPlan(db,rotateSessionPlan({actor:u.id,passwordHash:u.password,oldDigest:cookieToken(req),newDigest:digestToken(t),expires:Date.now()+604800000}));
    });
    res.setHeader('Set-Cookie',`session=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800${process.env.SECURE_COOKIE==='1'?'; Secure':''}`);
};
const json = (res, x, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(x)); };
async function bytes(req, max = 65536) { const parts = []; let size = 0; for await (const c of req) {
    size += c.length;
    if (size > max)
        error(413, 'File or request is too large.');
    parts.push(c);
} if (req.adultAuth) {
    const current = (await auth(req));
    if (!current || current.id !== req.adultAuth.id || current.role !== req.adultAuth.role)
        error(401, 'Session changed. Sign in again.');
    if (trustRequired(current) && !trustAllowed(new URL(req.url, 'http://local').pathname, req.method, current))
        error(403, 'Profile photo required.');
} return Buffer.concat(parts); }
async function body(req) { try {
    const value = JSON.parse((await bytes(req)).toString() || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value))
        error(400, 'Expected a JSON object');
    return value;
}
catch (e) {
    if (e.status)
        throw e;
    error(400, 'Invalid JSON');
} }
const getPost = async (id, u) => (await one(`SELECT p.* FROM posts p WHERE p.id=? AND (p.status='published' OR p.user_id=? OR ?=1) AND (${audience(u.id)} OR ?=1) AND (${fresh} OR ?=1) AND (EXISTS(SELECT 1 FROM users WHERE id=p.user_id AND status='active') OR ?=1) AND NOT EXISTS(SELECT 1 FROM blocks WHERE (user_id=? AND target=p.user_id) OR (target=? AND user_id=p.user_id))`, id, u.id, staff(u) ? 1 : 0, staff(u) ? 1 : 0, staff(u) ? 1 : 0, staff(u) ? 1 : 0, u.id, u.id));
const postSelect = `SELECT p.*,u.name,u.avatar,u.kind AS account_kind,u.badge,s.name AS space_name,(SELECT COUNT(*) FROM likes WHERE post_id=p.id) AS likes,(SELECT COUNT(*) FROM comments WHERE post_id=p.id AND status='published') AS comments,EXISTS(SELECT 1 FROM likes WHERE post_id=p.id AND user_id=?) AS liked,EXISTS(SELECT 1 FROM saves WHERE post_id=p.id AND user_id=?) AS saved FROM posts p JOIN users u ON u.id=p.user_id LEFT JOIN spaces s ON s.id=p.space_id`;
// v0.5: public video discovery, channels, playlists and private watch history.
const videoVisible = uid => `p.kind='video' AND p.status='published' AND p.expires IS NULL AND u.status='active' AND ${audience(uid)} AND NOT EXISTS(SELECT 1 FROM blocks WHERE (user_id=${Number(uid)} AND target=p.user_id) OR (target=${Number(uid)} AND user_id=p.user_id))`;
const videoSelect = postSelect.replace(' FROM posts p', `, (SELECT COUNT(*) FROM video_views h WHERE h.post_id=p.id AND h.user_id<>p.user_id) AS views FROM posts p`);
const videoRows = async (uid, extra = '', args = [], order = 'p.id DESC', limit = 100) => (await q(`${videoSelect} WHERE ${videoVisible(uid)} ${extra} ORDER BY ${order} LIMIT ${limit}`, uid, uid, ...args));
const channelById = async (id, uid) => (await one(`SELECT s.*,u.name AS owner_name,u.badge,u.avatar,EXISTS(SELECT 1 FROM memberships WHERE user_id=? AND space_id=s.id) AS joined,(SELECT COUNT(*) FROM memberships m JOIN users x ON x.id=m.user_id WHERE m.space_id=s.id AND m.user_id<>s.owner AND x.status='active') AS subscribers FROM spaces s JOIN users u ON u.id=s.owner WHERE s.id=? AND s.type='channel' AND u.status='active'`, uid, id));
const allowedChannel = async (id, u) => { const s = (await channelById(id, u.id)); if (!s || (await blocked(u.id, s.owner)))
    error(404, 'Channel unavailable'); return s; };
const allowedVideo = async (id, u) => { const v = (await videoRows(u.id, 'AND p.id=?', [id]))[0]; if (!v)
    error(404, 'Video unavailable'); return v; };
const playlistAccess = async (id, u) => { const l = (await one('SELECT * FROM video_playlists WHERE id=?', id)); if (!l)
    error(404, 'Playlist unavailable'); if (l.channel_id)
    (await allowedChannel(l.channel_id, u));
else if (l.owner !== u.id)
    error(404, 'Playlist unavailable'); return l; };
// v0.6: audio library uses the same visibility rules as long-form video.
const audioRows = async (uid, extra = '', args = [], order = 'p.id DESC') => (await q(`${postSelect} WHERE ${videoVisible(uid).replace("p.kind='video'", "p.kind='audio'")} ${extra} ORDER BY ${order} LIMIT 100`, uid, uid, ...args));
const allowedAudio = async (id, u) => { const a = (await audioRows(u.id, 'AND p.id=?', [id]))[0]; if (!a)
    error(404, 'Audio unavailable'); return a; };
const audioList = async (id, u) => { const l = (await one('SELECT * FROM audio_playlists WHERE id=? AND owner=?', id, u.id)); if (!l)
    error(404, 'Audio playlist unavailable'); return l; };
const communityRole = async (s, uid) => s.owner === uid ? 'owner' : (await one('SELECT role FROM community_roles WHERE space_id=? AND user_id=?', s.id, uid))?.role || 'member';
const communityMember = async (s, uid) => s.owner === uid || !!(await one('SELECT 1 FROM memberships WHERE space_id=? AND user_id=?', s.id, uid));
const communityManage = async (s, uid) => ['owner', 'admin'].includes((await communityRole(s, uid)));
const communityRead = async (s, uid) => s.type === 'page' || s.privacy === 'public' || (await communityMember(s, uid));
const communityPublish = async (s, uid) => (await communityManage(s, uid)) || (s.type === 'group' && s.posting === 'members' && (await communityMember(s, uid)));
const community = async (id, u) => { const s = (await one("SELECT s.*,o.name AS owner_name,o.badge AS owner_badge FROM spaces s JOIN users o ON o.id=s.owner WHERE s.id=? AND s.type IN ('page','group') AND o.status='active'", id)); if (!s || (await blocked(u.id, s.owner)))
    error(404, 'Community unavailable'); return s; };
const communitySummary = async (s, u) => ({ ...s, joined: (await communityMember(s, u.id)), role: (await communityRole(s, u.id)), canRead: (await communityRead(s, u.id)), canPost: (await communityPublish(s, u.id)), requested: !!(await one('SELECT 1 FROM community_requests WHERE space_id=? AND user_id=?', s.id, u.id)), members: (await one("SELECT COUNT(*) n FROM memberships m JOIN users x ON x.id=m.user_id WHERE m.space_id=? AND x.status='active'", s.id)).n });
const chatMembers = async (cid) => (await q("SELECT x.id,x.name,x.status FROM conversation_members cm JOIN users x ON x.id=cm.user_id WHERE cm.conversation_id=? AND cm.active=1", cid));
async function chatAllowed(cid, uid) { const members = (await chatMembers(cid)); if (!members.some(x => x.id === uid && x.status === 'active'))
    return false; const c = (await one('SELECT kind FROM conversations WHERE id=?', cid)); if (c?.kind === 'direct' && (members.length !== 2 || members.some(x => x.status !== 'active') || (await friendState(members[0].id, members[1].id)) !== 'accepted'))
    return false; return !(await asyncArray("some", (await q('SELECT user_id AS id FROM conversation_members WHERE conversation_id=?', cid)), async (x) => x.id !== uid && (await blocked(uid, x.id)))); }
async function chatTitle(c, uid) { return c.kind === 'group' ? c.title : (await chatMembers(c.id)).find(x => x.id !== uid)?.name || 'Direct message'; }
const rate = new Map();
const rateCleanup = setInterval(() => { const now = Date.now(); for (const [key, v] of rate)
    if (now - v[1] > 120000)
        rate.delete(key); }, 60000);
rateCleanup.unref();
function throttle(req, key, limit = 20) { const k = (req.socket.remoteAddress || '') + key, now = Date.now(), v = rate.get(k) || [0, now]; if (now - v[1] > 60000) {
    v[0] = 0;
    v[1] = now;
} if (++v[0] > limit)
    error(429, 'Too many requests. Try again in a minute.'); rate.set(k, v); }
function mimeOf(b) { if (b.length < 12)
    return ''; if (b[0] === 255 && b[1] === 216 && b[2] === 255)
    return 'image/jpeg'; if (b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return 'image/png'; if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP')
    return 'image/webp'; if (b.toString('ascii', 4, 8) === 'ftyp')
    return 'video/mp4'; if (b.subarray(0, 4).equals(Buffer.from([26, 69, 223, 163])))
    return 'video/webm'; if (b.toString('ascii', 0, 3) === 'ID3' || (b[0] === 255 && (b[1] & 224) === 224))
    return 'audio/mpeg'; if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE')
    return 'audio/wav'; if (b.toString('ascii', 0, 4) === 'OggS')
    return 'audio/ogg'; return ''; }
// v0.10: small, private-preview WebRTC broadcasts. Signaling is ephemeral; media is peer-to-peer.
const livePeers = new Map(), liveNow = () => Math.floor(Date.now() / 1000), liveHost = u => u.role === 'owner' || educator(u) || ['Creator', 'Naat Khawan', 'Qari / Hafiz'].includes(u.badge);
async function liveEligible(r, u) { if (!r || !u || u.status !== 'active' || (await blocked(r.host, u.id)) || (await one('SELECT 1 FROM live_removed WHERE room_id=? AND user_id=?', r.id, u.id)))
    return false; const h = (await one('SELECT * FROM users WHERE id=?', r.host)); if (!h || h.status !== 'active' || !liveHost(h))
    return false; if (r.course_id) {
    const c = (await one("SELECT s.owner,COALESCE(cs.paused,0) paused FROM spaces s LEFT JOIN course_settings cs ON cs.space_id=s.id WHERE s.id=? AND s.type='course'", r.course_id));
    if (!c || c.paused || c.owner !== r.host || !educator(h) || !(await courseMember(r.course_id, u.id)) && u.id !== r.host)
        return false;
} return true; }
async function liveStop(id, status = 'ended') { (await run("UPDATE live_rooms SET status=?,ended=? WHERE id=? AND status IN ('scheduled','live')", status, liveNow(), id)); livePeers.delete(id); }
async function liveSweep() { const now = liveNow(); for (const r of (await q("SELECT * FROM live_rooms WHERE status='live'"))) {
    if (r.last_seen < now - 30 || !(await liveEligible(r, (await one('SELECT * FROM users WHERE id=?', r.host))))) {
        (await liveStop(r.id));
        continue;
    }
    const peers = livePeers.get(r.id);
    if (!peers)
        continue;
    for (const [k, v] of peers) {
        if (v.seen < now - 30 || !(await liveEligible(r, (await one('SELECT * FROM users WHERE id=?', v.uid)))))
            peers.delete(k);
    }
} }
async function liveRoom(id, u) { (await liveSweep()); const r = (await one('SELECT r.*,h.name host_name,h.badge host_badge FROM live_rooms r JOIN users h ON h.id=r.host WHERE r.id=?', id)); if (!(await liveEligible(r, u)))
    error(404, 'Live room unavailable'); return r; }
function liveMap(id) { if (!livePeers.has(id))
    livePeers.set(id, new Map()); return livePeers.get(id); }
function liveSDP(x, type) { if (!x || x.type !== type || typeof x.sdp !== 'string' || x.sdp.length > 60000 || !x.sdp.startsWith('v=0'))
    error(400, 'Invalid WebRTC description'); return { type, sdp: x.sdp }; }
async function liveApi(req, res, p, m, u) {
    if (p === '/api/live' && m === 'GET') {
        (await liveSweep());
        return json(res, { rooms: (await asyncArray("filter", (await q("SELECT r.*,h.name host_name,h.badge host_badge FROM live_rooms r JOIN users h ON h.id=r.host WHERE r.status IN ('scheduled','live') OR r.host=? ORDER BY CASE r.status WHEN 'live' THEN 0 WHEN 'scheduled' THEN 1 ELSE 2 END,r.starts LIMIT 300", u.id)), async (r) => (await liveEligible(r, u)))), canHost: liveHost(u), courses: (await q("SELECT s.id,s.name FROM spaces s LEFT JOIN course_settings c ON c.space_id=s.id WHERE s.type='course' AND s.owner=? AND COALESCE(c.paused,0)=0", u.id)).filter(() => educator(u)) });
    }
    if (p === '/api/live' && m === 'POST') {
        if (!liveHost(u))
            error(403, 'Verified host or owner required');
        const b = await body(req), title = clean(b.title, 100), description = clean(b.description, 1500), course = Number(b.courseId) || null, starts = Number(b.starts) || liveNow();
        if (!title || !Number.isSafeInteger(starts) || starts < liveNow() - 300 || starts > liveNow() + 86400 * 365 || !categories.includes(b.category) || b.policy !== true)
            error(400, 'Title, valid schedule, category and vocal-only agreement required');
        if (course) {
            const s = (await courseAccess(course, u));
            courseTeach(s, u);
        }
        if ((await one("SELECT COUNT(*) n FROM live_rooms WHERE host=? AND status='scheduled'", u.id)).n >= 20)
            error(400, 'Too many scheduled rooms');
        const id = Number((await run('INSERT INTO live_rooms(host,course_id,title,description,category,starts) VALUES(?,?,?,?,?,?)', u.id, course, title, description, b.category, starts)).lastInsertRowid);
        return json(res, { id }, 201);
    }
    if (p === '/api/admin/live' && m === 'GET') {
        if (!staff(u))
            error(403, 'Staff only');
        (await liveSweep());
        return json(res, { rooms: (await q('SELECT r.*,h.name host_name FROM live_rooms r JOIN users h ON h.id=r.host ORDER BY r.id DESC LIMIT 200')), reports: (await q("SELECT f.*,r.title,h.name reporter,z.body question FROM live_reports f JOIN live_rooms r ON r.id=f.room_id JOIN users h ON h.id=f.user_id LEFT JOIN live_questions z ON z.id=f.question_id WHERE f.status='open' ORDER BY f.id DESC LIMIT 200")) });
    }
    let a = p.match(/^\/api\/admin\/live\/(\d+)\/(stop|report)$/);
    if (a && m === 'POST') {
        if (!staff(u))
            error(403, 'Staff only');
        const id = Number(a[1]), b = await body(req), reason = clean(b.reason, 500);
        if (!reason)
            error(400, 'Reason required');
        if (a[2] === 'stop') {
            const r = (await one('SELECT * FROM live_rooms WHERE id=?', id));
            if (!r)
                error(404, 'Room not found');
            (await liveStop(id, 'stopped'));
            (await audit(u.id, r.host, 'stop live', reason));
        }
        else {
            const r = (await one("SELECT * FROM live_reports WHERE id=? AND status='open'", id));
            if (!r)
                error(404, 'Report unavailable');
            if (!['dismiss', 'stop', 'remove'].includes(b.action) || b.action === 'remove' && !r.question_id)
                error(400, 'Invalid decision');
            if (b.action === 'stop')
                (await liveStop(r.room_id, 'stopped'));
            if (b.action === 'remove')
                (await run('UPDATE live_questions SET removed=1 WHERE id=?', r.question_id));
            (await run("UPDATE live_reports SET status='resolved' WHERE id=?", id));
            (await audit(u.id, r.user_id, 'live report ' + b.action, reason));
        }
        return json(res, { ok: true });
    }
    const match = p.match(/^\/api\/live\/(\d+)(?:\/(start|end|join|poll|signal|leave|question|remove|kick|report))?$/);
    if (!match)
        error(404, 'Live endpoint not found');
    const id = Number(match[1]), op = match[2] || '', r = (await liveRoom(id, u)), host = r.host === u.id;
    if (!op && m === 'GET')
        return json(res, { room: r, host });
    if (m !== 'POST')
        error(405, 'Method not allowed');
    const b = await body(req);
    if (op === 'start') {
        if (!host || !liveHost(u))
            error(403, 'Host only');
        if (r.status !== 'scheduled' || r.starts > liveNow() + 300 || b.policy !== true)
            error(400, 'Room cannot start yet or policy not accepted');
        if ((await one("SELECT 1 FROM live_rooms WHERE host=? AND status='live'", u.id)))
            error(409, 'End your other broadcast first');
        (await run("UPDATE live_rooms SET status='live',last_seen=? WHERE id=?", liveNow(), id));
        liveMap(id);
        return json(res, { ok: true });
    }
    if (op === 'end') {
        if (!host)
            error(403, 'Host only');
        (await liveStop(id));
        return json(res, { ok: true });
    }
    if (op === 'report') {
        const reason = clean(b.reason, 500), qid = Number(b.questionId) || null;
        if (!reason || qid && !(await one('SELECT 1 FROM live_questions WHERE id=? AND room_id=?', qid, id)))
            error(400, 'Report reason required');
        throttle(req, 'live-report' + u.id, 10);
        (await run('INSERT INTO live_reports(room_id,user_id,question_id,reason) VALUES(?,?,?,?)', id, u.id, qid, reason));
        return json(res, { ok: true });
    }
    if (r.status !== 'live')
        error(409, 'Broadcast is not live');
    const peers = liveMap(id), key = clean(b.key, 64), peer = peers.get(key);
    if (op === 'join') {
        if (host)
            error(400, 'Host cannot join as viewer');
        for (const [k, v] of peers)
            if (v.uid === u.id)
                peers.delete(k);
        if (peers.size >= 4)
            error(409, 'Preview room is full (4 viewers)');
        const k = randomBytes(16).toString('hex');
        peers.set(k, { uid: u.id, seen: liveNow(), offer: null, answer: null });
        return json(res, { key: k });
    }
    if (!host && (!peer || peer.uid !== u.id))
        error(403, 'Join room first');
    if (op === 'poll') {
        if (host)
            (await run('UPDATE live_rooms SET last_seen=? WHERE id=?', liveNow(), id));
        else
            peer.seen = liveNow();
        const questions = (await asyncArray("filter", (await q("SELECT z.id,z.user_id,z.body,z.created,x.name FROM live_questions z JOIN users x ON x.id=z.user_id WHERE z.room_id=? AND z.removed=0 AND x.status='active' ORDER BY z.id DESC LIMIT 60", id)), async (z) => !(await blocked(u.id, z.user_id)))).reverse();
        return json(res, { peers: host ? (await asyncArray("map", [...peers], async ([k, v]) => ({ key: k, userId: v.uid, name: (await one('SELECT name FROM users WHERE id=?', v.uid))?.name, answer: v.answer }))) : [], offer: host ? null : peer.offer, viewers: peers.size, questions });
    }
    if (op === 'signal') {
        if (!peer)
            error(404, 'Viewer left');
        if (host) {
            if (peer.offer)
                error(409, 'Offer already set');
            peer.offer = liveSDP(b.description, 'offer');
        }
        else {
            if (!peer.offer || peer.answer)
                error(409, 'Offer unavailable or already answered');
            peer.answer = liveSDP(b.description, 'answer');
        }
        return json(res, { ok: true });
    }
    if (op === 'leave') {
        if (!host)
            peers.delete(key);
        return json(res, { ok: true });
    }
    if (op === 'question') {
        const text = clean(b.body, 500);
        if (!text)
            error(400, 'Enter a question');
        throttle(req, 'live-question' + u.id, 20);
        (await run('INSERT INTO live_questions(room_id,user_id,body) VALUES(?,?,?)', id, u.id, text));
        return json(res, { ok: true });
    }
    if (op === 'remove' || op === 'kick') {
        if (!host)
            error(403, 'Host only');
        if (op === 'remove')
            (await run('UPDATE live_questions SET removed=1 WHERE room_id=? AND id=?', id, Number(b.questionId)));
        else {
            if (!peer)
                error(404, 'Viewer left');
            (await run('INSERT OR IGNORE INTO live_removed VALUES(?,?)', id, peer.uid));
            peers.delete(key);
        }
        return json(res, { ok: true });
    }
    error(404, 'Live endpoint not found');
}
// v0.11: isolated simulation ledger. No payment credentials, real entitlements or cash transfers.
const moneyInt = (n, min = 100, max = 10000000) => { if (!Number.isSafeInteger(n) || n < min || n > max)
    error(400, 'Invalid amount in integer paise'); return n; };
const approvedCreator = async (id) => !!(await one("SELECT 1 FROM creator_applications a JOIN users u ON u.id=a.user_id WHERE a.user_id=? AND a.status='approved' AND u.status='active'", id));
const balance = async (id) => { const earned = (await one("SELECT COALESCE(SUM(share),0) n FROM test_orders WHERE creator=? AND status='simulated'", id)).n, reserved = (await one("SELECT COALESCE(SUM(amount),0) n FROM test_payouts WHERE user_id=? AND status IN ('pending','simulated')", id)).n; return { earned, reserved, available: earned - reserved }; };
async function creatorStats(id) { return (await one(`SELECT (SELECT COUNT(*) FROM posts WHERE user_id=$uid AND status='published' AND expires IS NULL) posts,(SELECT COUNT(*) FROM follows f JOIN users u ON u.id=f.user_id WHERE f.target=$uid AND u.status='active') followers,(SELECT COUNT(*) FROM likes l JOIN posts p ON p.id=l.post_id WHERE p.user_id=$uid AND p.status='published' AND l.user_id<>$uid) likes,(SELECT COUNT(*) FROM comments c JOIN posts p ON p.id=c.post_id WHERE p.user_id=$uid AND p.status='published' AND c.status='published') comments,(SELECT COUNT(*) FROM short_activity a JOIN posts p ON p.id=a.post_id WHERE p.user_id=$uid AND p.status='published' AND a.viewed=1 AND a.user_id<>$uid) shortViews,(SELECT COUNT(*) FROM video_views v JOIN posts p ON p.id=v.post_id WHERE p.user_id=$uid AND p.status='published' AND v.user_id<>$uid) videoViews`, { $uid: id })); }
async function moneyApi(req, res, p, m, u) {
    const uid = u.id, owner = u.role === 'owner';
    if (p.startsWith('/api/admin/finance') && !owner)
        error(403, 'Owner only');
    if (m === 'GET') {
        if (p === '/api/studio')
            return json(res, { stats: (await creatorStats(uid)), application: (await one('SELECT * FROM creator_applications WHERE user_id=?', uid)) || null, balance: (await balance(uid)), payouts: (await q('SELECT * FROM test_payouts WHERE user_id=? ORDER BY id DESC', uid)), courses: (await q("SELECT s.id,s.name,COALESCE(o.price,0) price FROM spaces s LEFT JOIN course_offers o ON o.space_id=s.id WHERE s.owner=? AND s.type='course'", uid)), canOffer: educator(u) });
        if (p === '/api/business')
            return json(res, { campaigns: (await q('SELECT * FROM ad_campaigns WHERE user_id=? ORDER BY id DESC', uid)), orders: (await q('SELECT * FROM test_orders WHERE buyer=? ORDER BY id DESC', uid)), offers: (await asyncArray("filter", (await q("SELECT s.id,s.name,u.name teacher,o.price,s.owner FROM course_offers o JOIN spaces s ON s.id=o.space_id JOIN users u ON u.id=s.owner JOIN creator_applications a ON a.user_id=s.owner LEFT JOIN course_settings c ON c.space_id=s.id WHERE u.status='active' AND a.status='approved' AND u.badge IN ('Teacher','Scholar','Institution') AND COALESCE(c.paused,0)=0 AND s.owner<>? AND o.price>0 LIMIT 100", uid)), async (x) => !(await blocked(uid, x.owner)))), premium: 9900 });
        if (p === '/api/admin/finance')
            return json(res, { totals: (await one("SELECT COUNT(*) orders,COALESCE(SUM(amount),0) gross,COALESCE(SUM(share),0) creator,COALESCE(SUM(amount-share),0) platform FROM test_orders WHERE status='simulated'")), applications: (await q('SELECT a.*,u.name,u.badge FROM creator_applications a JOIN users u ON u.id=a.user_id ORDER BY a.user_id DESC')), campaigns: (await q('SELECT a.*,u.name FROM ad_campaigns a JOIN users u ON u.id=a.user_id ORDER BY a.id DESC')), orders: (await q('SELECT o.*,u.name FROM test_orders o JOIN users u ON u.id=o.buyer ORDER BY o.id DESC')), payouts: (await q('SELECT p.*,u.name FROM test_payouts p JOIN users u ON u.id=p.user_id ORDER BY p.id DESC')) });
    }
    if (m !== 'POST')
        error(404, 'Not found');
    const b = await body(req);
    throttle(req, 'money' + uid, 30);
    if (p === '/api/studio/apply') {
        const statement = clean(b.statement, 1000);
        if (!statement || b.policy !== true)
            error(400, 'Statement and policy confirmation required');
        const old = (await one('SELECT status FROM creator_applications WHERE user_id=?', uid));
        if (old && old.status !== 'rejected')
            error(409, 'Application already submitted');
        (await run("INSERT INTO creator_applications(user_id,statement) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET statement=excluded.statement,status='pending',reason=''", uid, statement));
        return json(res, { ok: true });
    }
    if (p === '/api/studio/course-offer') {
        const s = (await courseAccess(Number(b.id), u));
        courseTeach(s, u);
        if (!(await approvedCreator(uid)))
            error(403, 'Approved creator required');
        const price = b.price === 0 ? 0 : moneyInt(b.price);
        (await run('INSERT INTO course_offers VALUES(?,?) ON CONFLICT(space_id) DO UPDATE SET price=excluded.price', s.id, price));
        return json(res, { ok: true });
    }
    if (p === '/api/studio/payout') {
        return json(res, (await asyncPlan(db, operationsPlan({ op: 'payout', actor: uid, amount: moneyInt(b.amount) }))));
    }
    if (p === '/api/business/campaign') {
        const title = clean(b.title, 100), copy = clean(b.copy, 1000), budget = moneyInt(b.budget, 10000);
        if (!title || !copy || b.policy !== true)
            error(400, 'Campaign title, copy and policy confirmation required');
        (await run('INSERT INTO ad_campaigns(user_id,title,copy,budget) VALUES(?,?,?,?)', uid, title, copy, budget));
        return json(res, { ok: true });
    }
    if (p === '/api/business/order') {
        let ref = 0, creator = null, amount, share = 0;
        const kind = b.kind;
        if (kind === 'premium')
            amount = 9900;
        else if (kind === 'campaign') {
            ref = Number(b.ref);
            const a = (await one("SELECT * FROM ad_campaigns WHERE id=? AND user_id=? AND status='approved'", ref, uid));
            if (!a)
                error(404, 'Approved campaign unavailable');
            amount = a.budget;
        }
        else if (kind === 'course') {
            ref = Number(b.ref);
            const s = (await courseAccess(ref, u)), offer = (await one('SELECT price FROM course_offers WHERE space_id=? AND price>0', ref)), teacher = (await one('SELECT badge FROM users WHERE id=?', s.owner));
            if (s.owner === uid || !offer || !(await approvedCreator(s.owner)) || !educator(teacher))
                error(403, 'Course offer unavailable');
            creator = s.owner;
            amount = offer.price;
            share = Math.floor(amount * 80 / 100);
        }
        else
            error(400, 'Unknown order type');
        if ((await one('SELECT id FROM test_orders WHERE buyer=? AND kind=? AND ref=?', uid, kind, ref)))
            error(409, 'Test order already exists');
        const id = Number((await run('INSERT INTO test_orders(buyer,kind,ref,amount,creator,share) VALUES(?,?,?,?,?,?)', uid, kind, ref, amount, creator, share)).lastInsertRowid);
        return json(res, { id }, 201);
    }
    const match = p.match(/^\/api\/admin\/finance\/(application|campaign|order|payout)\/(\d+)$/);
    if (match) {
        const [, kind, raw] = match, id = Number(raw), reason = clean(b.reason, 500);
        if (!reason)
            error(400, 'Decision reason required');
        (await transaction(async () => { if (kind === 'application' || kind === 'campaign') {
            const table = kind === 'application' ? 'creator_applications' : 'ad_campaigns', key = kind === 'application' ? 'user_id' : 'id', item = (await one(`SELECT * FROM ${table} WHERE ${key}=?`, id));
            if (!item)
                error(404, 'Request not found');
            if (!['approve', 'reject'].includes(b.action) || item.status !== 'pending')
                error(409, 'Request already decided or invalid');
            (await run(`UPDATE ${table} SET status=?,reason=? WHERE ${key}=?`, b.action === 'approve' ? 'approved' : 'rejected', reason, id));
            (await audit(uid, item.user_id, 'finance ' + kind + ' ' + b.action, reason));
        }
        else {
            const table = kind === 'order' ? 'test_orders' : 'test_payouts', item = (await one(`SELECT * FROM ${table} WHERE id=?`, id));
            if (!item)
                error(404, 'Request not found');
            if (!['simulate', 'reject'].includes(b.action) || item.status !== 'pending')
                error(409, 'Request already decided or invalid');
            if (kind === 'order' && (await one('SELECT 1 FROM gateway_test_orders WHERE order_id=?', id)))
                error(409, 'Gateway test order is isolated from manual simulation');
            if (kind === 'order' && b.action === 'simulate' && item.creator && !(await approvedCreator(item.creator)))
                error(409, 'Creator unavailable');
            (await run(`UPDATE ${table} SET status=?${kind === 'payout' ? ',reason=?' : ''} WHERE id=?`, b.action === 'simulate' ? 'simulated' : 'rejected', ...(kind === 'payout' ? [reason] : []), id));
            (await audit(uid, item.buyer || item.user_id, 'TEST ' + kind + ' ' + b.action, reason));
        } }));
        return json(res, { ok: true });
    }
    error(404, 'Not found');
}
// v0.17: provider sandbox is isolated from simulated balances and real entitlements.
const gateway = testGateway();
const gatewayFields = 'id,order_id,reference,subtotal,coins,discount,total,checkout_url,status,payment_id,created,paid_at';
async function gatewayApi(req, res, p, m, u) {
    if (p === '/api/payments/test' && m === 'GET')
        return json(res, { enabled: gateway.enabled, mode: 'TEST ONLY', coins: (await rewardBalance(u.id)), orders: (await q(`SELECT ${gatewayFields} FROM gateway_test_orders WHERE buyer=? ORDER BY id DESC LIMIT 100`, u.id)) });
    if (p === '/api/admin/payments/test' && m === 'GET') {
        if (u.role !== 'owner')
            error(403, 'Owner only');
        return json(res, { enabled: gateway.enabled, orders: (await q(`SELECT g.*,u.name FROM gateway_test_orders g JOIN users u ON u.id=g.buyer ORDER BY g.id DESC LIMIT 200`)), totals: (await one("SELECT COUNT(*) n,COALESCE(SUM(total),0) total FROM gateway_test_orders WHERE status='test_paid'")) });
    }
    if (p === '/api/payments/test/checkout' && m === 'POST') {
        if (!gateway.enabled)
            error(503, 'Razorpay test checkout is not configured');
        throttle(req, 'gateway:' + u.id, 5);
        const b = await body(req);
        if (b.testConsent !== true)
            error(400, 'Test-only confirmation required');
        const row = (await asyncPlan(db, operationsPlan({ op: 'checkout', actor: u.id, orderId: Number(b.orderId), reference: checkoutRef(), useCoins: b.useCoins })));
        if (row.existing) {
            if (row.status === 'awaiting_test_payment' || row.status === 'test_paid')
                return json(res, { id: row.id, status: row.status, url: row.status === 'awaiting_test_payment' ? row.checkout_url : null });
            error(409, 'Existing checkout requires owner review; no duplicate link created');
        }
        try {
            const link = await gateway.create(row.reference, row.total);
            (await run("UPDATE gateway_test_orders SET provider_id=?,checkout_url=?,status='awaiting_test_payment' WHERE id=? AND status='creating'", link.id, link.url, row.id));
            return json(res, { id: row.id, status: 'awaiting_test_payment', url: link.url }, 201);
        }
        catch (e) {
            (await run("UPDATE gateway_test_orders SET status='needs_review' WHERE id=? AND status='creating'", row.id));
            error(502, 'Test checkout unavailable; review the gateway dashboard before retrying');
        }
    }
    error(404, 'Not found');
}
async function gatewayWebhook(req, res) { const raw = await bytes(req, 262144), event = gateway.verify(raw, req.headers['x-razorpay-signature']); if (event.event !== 'payment_link.paid')
    return json(res, { ok: true, ignored: true }); return json(res, (await asyncPlan(db, operationsPlan({ op: 'paid', event })))); }
const apkFile = join(data, 'releases', 'android.apk');
const hostedApkUrl = configuredOrigin ? configuredOrigin + '/downloads/android.apk' : '';
const apkAvailable = () => { try {
    return lstatSync(apkFile).isFile() && statSync(apkFile).size > 0;
}
catch {
    return false;
} };
async function api(req, res, url) {
    const p = url.pathname, m = req.method;
    let u = (await auth(req));
    if (u)
        req.adultAuth = { id: u.id, role: u.role };
    if (!['GET', 'HEAD', 'POST'].includes(m))
        error(405, 'Method not allowed');
    if (m !== 'GET' && m !== 'HEAD') {
        const origin = req.headers.origin;
        if (origin && origin !== (configuredOrigin || `http://${req.headers.host}`))
            error(403, 'Invalid request origin');
        if (req.headers['sec-fetch-site'] === 'cross-site')
            error(403, 'Cross-site request blocked');
    }
    // Child credentials never grant access to adult accounts or ordinary platform APIs.
    const kid = (await kidSession(req));
    if (kid && !p.startsWith('/api/kids/'))
        error(403, 'Kids Mode is active. Ask your parent to exit.');
    if (trustRequired(u) && !trustAllowed(p, m, u))
        error(403, 'Add a profile photo to complete your account.');
    if (p.startsWith('/api/kids/')) {
        if (p === '/api/kids/state' && m === 'GET') {
            if (kid) {
                const active = !!(await one("SELECT 1 FROM users WHERE id=? AND status='active'", kid.parent));
                return json(res, { mode: 'child', nickname: kid.nickname, remaining: active ? Math.max(0, Math.ceil((kid.expires - Date.now()) / 1000)) : 0, lessons: active && kid.expires > Date.now() ? publicLessons() : [], completed: (await q('SELECT lesson FROM kids_progress WHERE profile=?', kid.id)).map(x => x.lesson) });
            }
            if (!u)
                return json(res, { mode: 'guest' });
            return json(res, { mode: 'parent', profiles: (await q('SELECT p.id,p.nickname,p.minutes,(SELECT COUNT(*) FROM kids_progress WHERE profile=p.id) completed FROM kids_profiles p WHERE parent=? ORDER BY id', u.id)), total: kidsLessons.length });
        }
        if (p === '/api/kids/exit' && m === 'POST') {
            if (!kid)
                error(401, 'No child session');
            throttle(req, 'kids-exit:' + kid.parent, 5);
            const b = await body(req), parent = (await one("SELECT * FROM users WHERE id=? AND status='active'", kid.parent));
            if (!parent || typeof b.password !== 'string' || b.password.length > 128 || !check(b.password, parent.password))
                error(403, 'Parent password incorrect or account unavailable');
            if(ownerMfa&&parent.role==='owner')error(403,'Sign in to the owner account separately.');
            (await transaction(async () => { if (!(await kidSession(req)))
                error(409, 'Session ended'); (await run('DELETE FROM kids_sessions WHERE token=?', kid.token)); (await session(res, parent.id)); }));
            return json(res, { ok: true });
        }
        if (p === '/api/kids/answer' && m === 'POST') {
            if (!kid || kid.expires <= Date.now() || !(await one("SELECT 1 FROM users WHERE id=? AND status='active'", kid.parent)))
                error(403, 'Learning session ended. Ask your parent.');
            throttle(req, 'kids-answer:' + kid.id, 30);
            const b = await body(req), l = kidsLessons.find(x => x.id === b.lesson);
            if (!l || !Number.isInteger(b.answer) || b.answer < 0 || b.answer >= l.answers.length)
                error(400, 'Choose a valid answer');
            if (b.answer === l.correct)
                (await run('INSERT OR IGNORE INTO kids_progress VALUES(?,?)', kid.id, l.id));
            return json(res, { correct: b.answer === l.correct, completed: (await q('SELECT lesson FROM kids_progress WHERE profile=?', kid.id)).map(x => x.lesson) });
        }
        if (!u || kid)
            error(403, 'Parent account required');
        if (m !== 'POST')
            error(405, 'Method not allowed');
        throttle(req, 'kids-parent:' + u.id, 12);
        const b = await body(req);
        u = (await auth(req));
        if (!u)
            error(401, 'Sign in again');
        if (typeof b.password !== 'string' || b.password.length > 128 || !check(b.password, u.password))
            error(403, 'Parent password incorrect');
        if (p === '/api/kids/create') {
            const nickname = clean(b.nickname, 24);
            if (!nickname || !['10', '20', '30', '45', '60'].includes(String(b.minutes)) || b.consent !== true)
                error(400, 'Enter a nickname, choose a time limit and confirm parental permission');
            if ((await one('SELECT COUNT(*) n FROM kids_profiles WHERE parent=?', u.id)).n >= 5)
                error(409, 'Maximum five child profiles');
            const id = Number((await run('INSERT INTO kids_profiles(parent,nickname,minutes) VALUES(?,?,?)', u.id, nickname, Number(b.minutes))).lastInsertRowid);
            return json(res, { id }, 201);
        }
        const profile = (await one('SELECT * FROM kids_profiles WHERE id=? AND parent=?', Number(b.id) || 0, u.id));
        if (!profile)
            error(404, 'Child profile not found');
        if (p === '/api/kids/delete') {
            (await run('DELETE FROM kids_profiles WHERE id=?', profile.id));
            return json(res, { ok: true });
        }
        if (p === '/api/kids/edit') {
            if (![10, 20, 30, 45, 60].includes(Number(b.minutes)))
                error(400, 'Invalid time limit');
            (await transaction(async () => { (await run('UPDATE kids_profiles SET minutes=? WHERE id=?', Number(b.minutes), profile.id)); (await run('UPDATE kids_sessions SET expires=MIN(expires,?) WHERE profile=?', Date.now() + Number(b.minutes) * 60000, profile.id)); }));
            return json(res, { ok: true });
        }
        if (p === '/api/kids/start') {
            if(ownerMfa&&u.role==='owner')error(403,'Use a separate ordinary parent account for Kids Mode when owner MFA is enabled.');
            const token = randomBytes(32).toString('hex');
            (await transaction(async () => { (await run('DELETE FROM sessions WHERE token=?', cookieToken(req))); (await run('INSERT INTO kids_sessions VALUES(?,?,?)', digestToken(token), profile.id, Date.now() + profile.minutes * 60000)); }));
            res.setHeader('Set-Cookie', `session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800${process.env.SECURE_COOKIE === '1' ? '; Secure' : ''}`);
            return json(res, { ok: true });
        }
        error(404, 'Unknown Kids operation');
    }
    // Owner-managed distribution links. Empty links mean no published native release.
    const releaseKeys = ['androidPlay', 'androidBeta', 'iosStore', 'iosBeta', 'androidApk'];
    const releases = async () => Object.fromEntries((await asyncArray("map", releaseKeys, async (k) => { const link = (await setting('release_' + k)) || ''; return [k, k === 'androidApk' && hostedApkUrl && link === hostedApkUrl && !apkAvailable() ? '' : link]; })));
    if (p === '/api/app-downloads' && m === 'GET')
        return json(res, { links: (await releases()) });
    if (p === '/api/admin/app-downloads' && m === 'POST') {
        if (u?.role !== 'owner')
            error(403, 'Owner only');
        const b = await body(req), links = {};
        for (const k of releaseKeys) {
            const v = k === 'androidApk' && b[k] === undefined ? ((await releases())[k] || '') : b[k];
            if (typeof v !== 'string' || v.length > 500)
                error(400, 'Invalid release link');
            if (!v.trim()) {
                links[k] = '';
                continue;
            }
            let l;
            try {
                l = new URL(v.trim());
            }
            catch {
                error(400, 'Enter a valid HTTPS release link');
            }
            const valid = { androidApk: /\.apk$/i.test(l.pathname) && l.hostname.includes('.') && !['localhost', '127.0.0.1'].includes(l.hostname), androidPlay: l.hostname === 'play.google.com' && l.pathname === '/store/apps/details' && /^[a-zA-Z][a-zA-Z0-9_.]+$/.test(l.searchParams.get('id') || ''), androidBeta: l.hostname === 'expo.dev' && /^\/accounts\/[^/]+\/projects\/[^/]+\/builds\/[0-9a-f-]+\/?$/i.test(l.pathname), iosStore: l.hostname === 'apps.apple.com' && /\/id\d+\/?$/.test(l.pathname), iosBeta: l.hostname === 'testflight.apple.com' && /^\/join\/[A-Za-z0-9]+\/?$/.test(l.pathname) };
            if (l.protocol !== 'https:' || l.username || l.password || l.port || !valid[k])
                error(400, 'Use an approved HTTPS store, beta or direct .apk link for ' + k);
            if (k === 'androidApk' && hostedApkUrl && l.href === hostedApkUrl && !apkAvailable())
                error(400, 'Permanent APK file is not installed yet.');
            links[k] = l.href;
        }
        (await transaction(async () => { for (const k of releaseKeys)
            (await setSetting('release_' + k, links[k])); (await audit(u.id, u.id, 'app download links', 'Updated mobile distribution settings')); }));
        return json(res, { links });
    }
    if (p === '/api/me' && m === 'GET')
        return json(res, { user: (await publicUser(u)), categories, kinds, publication: (await instant()) ? 'instant' : 'manual', registrationOpen: await controls.registrationOpen(), passwordRecovery: recoveryEnabled });
    if (p === '/api/register' && m === 'POST') {
        await controls.requireRegistration();
        throttle(req, 'auth', 8);
        const b = await body(req), name = clean(b.name, 70), email = clean(b.email, 160).toLowerCase(), pw = String(b.password || ''), kind = kinds.includes(b.kind) ? b.kind : 'Member';
        if (!/^rehearsal-[a-z0-9-]+@example\.invalid$/.test(email) || !name || !/^\S+@\S+\.\S+$/.test(email) || pw.length < 10 || pw.length > 128 || b.adult !== true)
            error(400, 'Enter a name, valid email, password of 10–128 characters and confirm age 18+.');
        const id=await transaction(async()=>{await controls.requireRegistration();return asyncRunPlan(db,registerPlan({name,email,passwordHash:hash(pw),kind,code:clean(b.referral,24).toUpperCase()}));});
        const created = (await one('SELECT * FROM users WHERE id=?', id));
        (await rotateSession(req, res, created));
        return json(res, { user: (await publicUser(created)) }, 201);
    }
    if (p === '/api/login' && m === 'POST') {
        throttle(req, 'auth', 8);
        const b=await body(req),pw=typeof b.password==='string'?b.password:'',email=clean(b.email,160).toLowerCase();
        if(!loginAttempts.allowed(email))error(429,'Too many failed sign-in attempts. Try again in five minutes.');
        u=await one('SELECT * FROM users WHERE email=?',email);
        const valid=pw.length<=128&&check(pw,u?.password||dummyPassword);
        if(!u||!valid){loginAttempts.failed(email);error(401,'Incorrect email or password');}
        if(u.status!=='active')error(403,'This account is suspended. Contact support.');
        try{await rotateSession(req,res,u,b.otp);}catch(e){if(e.status===401)loginAttempts.failed(email);throw e;}
        loginAttempts.clear(email);
        return json(res, { user: (await publicUser(u)) });
    }
    if (p === '/api/password/forgot' && m === 'POST') {
        if (!recoveryEnabled)
            error(503, 'Email recovery is not configured yet. Contact support.');
        throttle(req, 'password-recovery-request', 12);
        const b = await body(req), email = clean(b.email, 160).toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
            error(400, 'Enter a valid email address.');
        const candidate = (await one("SELECT id,email FROM users WHERE email=? AND status='active' AND role='member'", email)), now = Date.now();
        if (candidate && (!(await one('SELECT issued FROM password_recovery WHERE user_id=? AND issued>?', candidate.id, now - 120000)))) {
            const token = randomBytes(32).toString('hex'), digest = digestToken(token);
            (await run('INSERT INTO password_recovery(user_id,token_digest,issued,expires) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET token_digest=excluded.token_digest,issued=excluded.issued,expires=excluded.expires', candidate.id, digest, now, now + 20 * 60000));
            const link = configuredOrigin + '/#reset=' + token;
            // Return the same response regardless of account existence or delivery outcome. Never log a reset link or provider credentials.
            void fetch('https://api.brevo.com/v3/smtp/email', { method: 'POST', headers: { 'api-key': recoveryKey, 'Content-Type': 'application/json', 'Accept': 'application/json' }, body: JSON.stringify({ sender: { email: recoverySender, name: 'Community' }, to: [{ email: candidate.email }], subject: 'Reset your Community password', textContent: 'To reset your password, open this one-time link within 20 minutes: ' + link + '\nIf you did not request this, ignore this email.' }), redirect: 'error', signal: AbortSignal.timeout(10000) }).then(r => { if (!r.ok)
                throw Error('delivery rejected'); return r.body?.cancel(); }).catch(() => { console.error('Password recovery email could not be delivered. Check transactional email settings.'); });
        }
        return json(res, { ok: true, message: 'If an eligible account exists, a password reset email will be sent.' });
    }
    if (p === '/api/password/reset' && m === 'POST') {
        if (!recoveryEnabled)
            error(503, 'Email recovery is not configured yet. Contact support.');
        throttle(req, 'password-recovery-reset', 12);
        const b = await body(req), token = b.token, pw = b.password;
        if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) || typeof pw !== 'string' || pw.length < 10 || pw.length > 128)
            error(400, 'Enter a valid reset link and a password of 10–128 characters.');
        (await asyncPlan(db, resetPasswordPlan({ digest: digestToken(token), passwordHash: hash(pw), now: Date.now() })));
        return json(res, { ok: true });
    }
    if (!u)
        error(401, 'Please sign in');
    const emailConfirm=emailVerification({one,run,enabled:recoveryEnabled,send:brevoConfirmation({key:recoveryKey,sender:recoverySender})});
    if(p==='/api/account/email-verification'&&m==='GET')return json(res,await emailConfirm.status(u));
    if(p==='/api/account/email-verification'&&m==='POST'){throttle(req,'email-confirm:'+u.id,8);const b=await body(req);u=await auth(req);if(!u)error(401,'Please sign in');if(b.action==='request')return json(res,await emailConfirm.request(u));if(b.action==='confirm')return json(res,await emailConfirm.confirm(u,b.code));error(400,'Invalid email verification action');}
    if (p === '/api/account/security' && m === 'GET') {
        return json(res, { activeSessions: (await one('SELECT COUNT(*) n FROM sessions WHERE user_id=? AND expires>?', u.id, Date.now())).n, email: u.email });
    }
    if (p === '/api/account/security' && m === 'POST') {
        throttle(req, 'account-security:' + u.id, 5);
        const b = await body(req), current = b.currentPassword;
        u = (await auth(req));
        if (!u)
            error(401, 'Please sign in');
        if (typeof current !== 'string' || current.length > 128 || !check(current, u.password))
            error(403, 'Current password is incorrect.');
        if (!['password', 'revoke'].includes(b.action))
            error(400, 'Invalid security action.');
        if (b.action === 'password' && (typeof b.newPassword !== 'string' || b.newPassword.length < 10 || b.newPassword.length > 128 || b.newPassword === current))
            error(400, 'Choose a different password of 10–128 characters.');
        (await transaction(async () => { if (b.action === 'password') {
            (await run('UPDATE users SET password=? WHERE id=?', hash(b.newPassword), u.id));
            (await run('DELETE FROM password_recovery WHERE user_id=?', u.id));
        } (await run('DELETE FROM sessions WHERE user_id=?', u.id)); (await run('UPDATE kids_sessions SET expires=0 WHERE profile IN (SELECT id FROM kids_profiles WHERE parent=?)', u.id)); (await session(res, u.id)); }));
        return json(res, { ok: true, activeSessions: 1 });
    }
    if (p === '/api/rewards' && m === 'GET') {
        let c = (await one('SELECT code FROM reward_codes WHERE user_id=?', u.id));
        if (!c) {
            (await run('INSERT INTO reward_codes VALUES(?,?)', u.id, randomBytes(8).toString('hex').toUpperCase()));
            c = (await one('SELECT code FROM reward_codes WHERE user_id=?', u.id));
        }
        return json(res, { code: c.code, balance: (await rewardBalance(u.id)), claim: (await one('SELECT status FROM reward_claims WHERE user_id=?', u.id))?.status || 'not_eligible', referrals: (await q('SELECT status,COUNT(*) n FROM reward_claims WHERE referrer=? GROUP BY status', u.id)), ledger: (await q('SELECT delta,description,created FROM reward_ledger WHERE user_id=? ORDER BY id DESC LIMIT 100', u.id)), supporter: !!(await one("SELECT 1 FROM reward_unlocks WHERE user_id=? AND item='supporter'", u.id)) });
    }
    if (p === '/api/rewards/redeem' && m === 'POST') {
        const b = await body(req);
        return json(res, (await asyncPlan(db, redeemPlan({ actor: u.id, item: b.item }))));
    }
    if (p === '/api/admin/rewards' && m === 'GET') {
        if (u.role !== 'owner')
            error(403, 'Owner only');
        return json(res, { claims: (await q("SELECT c.user_id,c.referrer,c.status,c.created,x.name,x.email,r.name referrer_name FROM reward_claims c JOIN users x ON x.id=c.user_id LEFT JOIN users r ON r.id=c.referrer WHERE c.status='pending' ORDER BY c.created LIMIT 100")) });
    }
    const rewardMatch = p.match(/^\/api\/admin\/rewards\/(\d+)$/);
    if (rewardMatch && m === 'POST') {
        if (u.role !== 'owner')
            error(403, 'Owner only');
        const b = await body(req), id = Number(rewardMatch[1]), reason = clean(b.reason, 300);
        if (!['approve', 'reject'].includes(b.action) || !reason)
            error(400, 'Decision and reason required');
        (await transaction(async () => { const c = (await one("SELECT c.*,x.status account_status FROM reward_claims c JOIN users x ON x.id=c.user_id WHERE c.user_id=?", id)); if (!c || c.status !== 'pending')
            error(409, 'Claim unavailable'); if (id === u.id || c.referrer === u.id)
            error(403, 'Independent review required'); if (b.action === 'approve') {
            if (c.account_status !== 'active')
                error(409, 'Account unavailable');
            if (trustMode === 'review' && !(await identityReady((await one('SELECT * FROM users WHERE id=?', id)))))
                error(409, 'Complete identity review before approving rewards.');
            if (c.referrer) {
                if (!(await one("SELECT 1 FROM users WHERE id=? AND status='active'", c.referrer)))
                    error(409, 'Referrer unavailable');
                if ((await one("SELECT COUNT(*) n FROM reward_claims WHERE referrer=? AND status='approved'", c.referrer)).n >= 20)
                    error(409, 'Referral limit reached');
            }
            (await run('INSERT INTO reward_ledger(user_id,delta,event,description) VALUES(?,?,?,?)', id, 100, 'join:' + id, 'Approved welcome reward'));
            if (c.referrer)
                (await run('INSERT INTO reward_ledger(user_id,delta,event,description) VALUES(?,?,?,?)', c.referrer, 50, 'referral:' + id, 'Approved referral reward'));
        } (await run('UPDATE reward_claims SET status=?,reason=? WHERE user_id=?', b.action === 'approve' ? 'approved' : 'rejected', reason, id)); (await audit(u.id, id, 'reward ' + b.action, reason)); }));
        return json(res, { ok: true });
    }
    if (p.startsWith('/api/payments/test') || p === '/api/admin/payments/test')
        return (await gatewayApi(req, res, p, m, u));
    if (/^\/api\/(studio|business|admin\/finance)(?:\/|$)/.test(p))
        return (await moneyApi(req, res, p, m, u));
    if (p === '/api/live' || p.startsWith('/api/live/') || p === '/api/admin/live' || p.startsWith('/api/admin/live/'))
        return (await liveApi(req, res, p, m, u));
    // Education API. No client-controlled grades or certificate eligibility.
    if (p === '/api/education' && m === 'GET') {
        const term = '%' + clean(url.searchParams.get('q'), 100) + '%';
        const courses = (await asyncArray("map", (await asyncArray("filter", (await q(`SELECT s.*,x.name owner_name,x.badge owner_badge,EXISTS(SELECT 1 FROM memberships WHERE user_id=? AND space_id=s.id) joined,(SELECT COUNT(*) FROM memberships WHERE space_id=s.id AND user_id<>s.owner) students FROM spaces s JOIN users x ON x.id=s.owner LEFT JOIN course_settings cs ON cs.space_id=s.id WHERE s.type='course' AND x.status='active' AND COALESCE(cs.paused,0)=0 AND (s.name LIKE ? OR s.description LIKE ? OR x.name LIKE ?) ORDER BY s.id DESC LIMIT 200`, u.id, term, term, term)), async (s) => !(await blocked(u.id, s.owner)))), async (s) => ({ ...s, progress: s.joined ? (await courseCompletion(s.id, u.id)) : null })));
        return json(res, { courses, canTeach: educator(u) });
    }
    if (p === '/api/admin/education' && m === 'GET') {
        if (!manager(u))
            error(403, 'Administrator only');
        return json(res, { courses: (await q("SELECT s.id,s.name,x.name owner_name,x.badge owner_badge,COALESCE(cs.paused,0) paused FROM spaces s JOIN users x ON x.id=s.owner LEFT JOIN course_settings cs ON cs.space_id=s.id WHERE s.type='course' ORDER BY s.id DESC LIMIT 200")) });
    }
    let edAdmin = p.match(/^\/api\/admin\/education\/(\d+)$/);
    if (edAdmin && m === 'POST') {
        if (!manager(u))
            error(403, 'Administrator only');
        const id = Number(edAdmin[1]), s = (await one("SELECT * FROM spaces WHERE id=? AND type='course'", id)), b = await body(req), reason = clean(b.reason, 500);
        if (!s)
            error(404, 'Course not found');
        if (typeof b.paused !== 'boolean' || !reason)
            error(400, 'Decision and reason required');
        (await transaction(async () => { (await run('INSERT INTO course_settings VALUES(?,?) ON CONFLICT(space_id) DO UPDATE SET paused=excluded.paused', id, Number(b.paused))); (await audit(u.id, s.owner, b.paused ? 'pause course' : 'restore course', `Course ${id}: ${reason}`)); }));
        return json(res, { ok: true });
    }
    let edMatch = p.match(/^\/api\/education\/(\d+)(?:\/(assignment|submit|grade|quiz|attempt|session|attendance|certificate|edit))?$/);
    if (edMatch) {
        const id = Number(edMatch[1]), s = (await courseAccess(id, u)), op = edMatch[2], teaching = s.owner === u.id && educator(u), joined = (await courseMember(id, u.id));
        if (m === 'GET' && !op) {
            const result = { course: s, teaching, joined, progress: joined ? (await courseCompletion(id, u.id)) : null, lessons: [], assignments: [], quizzes: [], sessions: [], students: [], certificate: null };
            if (joined) {
                result.lessons = (await q('SELECT l.*,EXISTS(SELECT 1 FROM progress WHERE user_id=? AND lesson_id=l.id) complete FROM lessons l WHERE space_id=? ORDER BY id', u.id, id));
                result.assignments = (await q('SELECT a.*,s.answer,s.score,s.feedback FROM course_assignments a LEFT JOIN course_submissions s ON s.assignment_id=a.id AND s.user_id=? WHERE a.space_id=? ORDER BY a.id', u.id, id));
                result.quizzes = (await q('SELECT z.*,a.best,a.attempts FROM course_quizzes z LEFT JOIN course_attempts a ON a.quiz_id=z.id AND a.user_id=? WHERE z.space_id=? ORDER BY z.id', u.id, id)).map(z => ({ ...z, questions: JSON.parse(z.questions).map(({ prompt, options }) => ({ prompt, options })) }));
                result.sessions = (await q('SELECT c.*,a.present FROM course_sessions c LEFT JOIN course_attendance a ON a.session_id=c.id AND a.user_id=? WHERE c.space_id=? ORDER BY c.starts', u.id, id));
                result.certificate = (await one('SELECT * FROM course_certificates WHERE space_id=? AND user_id=?', id, u.id)) || null;
            }
            if (teaching) {
                result.students = (await asyncArray("map", (await asyncArray("filter", (await q("SELECT x.id,x.name,x.badge FROM memberships m JOIN users x ON x.id=m.user_id WHERE m.space_id=? AND x.id<>? AND x.status='active' ORDER BY x.name LIMIT 200", id, u.id)), async (x) => !(await blocked(u.id, x.id)))), async (x) => ({ ...x, progress: (await courseCompletion(id, x.id)) })));
                for (const a of result.assignments)
                    a.submissions = (await asyncArray("filter", (await q("SELECT z.*,x.name FROM course_submissions z JOIN users x ON x.id=z.user_id JOIN memberships m ON m.user_id=x.id AND m.space_id=? WHERE z.assignment_id=? AND x.status='active'", id, a.id)), async (x) => !(await blocked(u.id, x.user_id))));
                for (const c of result.sessions)
                    c.attendance = (await q('SELECT user_id,present FROM course_attendance WHERE session_id=?', c.id)).filter(x => result.students.some(y => y.id === x.user_id));
            }
            return json(res, result);
        }
        if (m === 'POST' && op) {
            const b = await body(req);
            if (['assignment', 'grade', 'quiz', 'session', 'attendance', 'edit'].includes(op))
                courseTeach(s, u);
            else
                (await courseStudy(s, u));
            if (op === 'edit') {
                const name = clean(b.name, 80);
                if (!name)
                    error(400, 'Course name required');
                (await run('UPDATE spaces SET name=?,description=? WHERE id=?', name, clean(b.description, 1000), id));
            }
            if (op === 'assignment') {
                const title = clean(b.title, 120), instructions = clean(b.instructions, 10000), max = Number(b.maxScore);
                if (!title || !instructions || !Number.isInteger(max) || max < 1 || max > 1000)
                    error(400, 'Title, instructions and valid maximum score required');
                (await run('INSERT INTO course_assignments(space_id,title,instructions,max_score) VALUES(?,?,?,?)', id, title, instructions, max));
            }
            if (op === 'submit') {
                const a = (await one('SELECT * FROM course_assignments WHERE id=? AND space_id=?', Number(b.assignmentId), id)), answer = clean(b.answer, 10000);
                if (!a || !answer || s.owner === u.id)
                    error(400, 'Choose an assignment and enter your work');
                const old = (await one('SELECT score FROM course_submissions WHERE assignment_id=? AND user_id=?', a.id, u.id));
                if (old?.score !== null && old?.score !== undefined)
                    error(409, 'Graded work cannot be replaced');
                (await run('INSERT INTO course_submissions(assignment_id,user_id,answer) VALUES(?,?,?) ON CONFLICT(assignment_id,user_id) DO UPDATE SET answer=excluded.answer', a.id, u.id, answer));
            }
            if (op === 'grade') {
                const a = (await one('SELECT * FROM course_assignments WHERE id=? AND space_id=?', Number(b.assignmentId), id)), uid = Number(b.userId), score = Number(b.score);
                if (!a || !Number.isInteger(score) || score < 0 || score > a.max_score || !(await courseMember(id, uid)) || (await blocked(u.id, uid)) || !(await one('SELECT 1 FROM course_submissions WHERE assignment_id=? AND user_id=?', a.id, uid)))
                    error(400, 'Invalid grade or submission');
                (await run('UPDATE course_submissions SET score=?,feedback=? WHERE assignment_id=? AND user_id=?', score, clean(b.feedback, 3000), a.id, uid));
            }
            if (op === 'quiz') {
                const title = clean(b.title, 120), questions = Array.isArray(b.questions) ? b.questions.map(z => ({ prompt: clean(z?.prompt, 500), options: Array.isArray(z?.options) ? z.options.map(x => clean(x, 200)) : [], correct: Number(z?.correct) })) : [];
                if (!title || questions.length < 1 || questions.length > 10 || questions.some(z => !z.prompt || z.options.length < 2 || z.options.length > 4 || z.options.some(x => !x) || new Set(z.options).size !== z.options.length || !Number.isInteger(z.correct) || z.correct < 0 || z.correct >= z.options.length))
                    error(400, 'Provide 1–10 valid questions with distinct options and correct answers');
                (await run('INSERT INTO course_quizzes(space_id,title,questions) VALUES(?,?,?)', id, title, JSON.stringify(questions)));
            }
            if (op === 'attempt') {
                const z = (await one('SELECT * FROM course_quizzes WHERE id=? AND space_id=?', Number(b.quizId), id));
                if (!z || s.owner === u.id)
                    error(400, 'Quiz unavailable');
                const questions = JSON.parse(z.questions), answers = b.answers;
                if (!Array.isArray(answers) || answers.length !== questions.length || answers.some((x, i) => !Number.isInteger(x) || x < 0 || x >= questions[i].options.length))
                    error(400, 'Answer every question');
                const score = Math.floor(100 * questions.filter((q, i) => q.correct === answers[i]).length / questions.length);
                (await run('INSERT INTO course_attempts(quiz_id,user_id,best) VALUES(?,?,?) ON CONFLICT(quiz_id,user_id) DO UPDATE SET best=MAX(best,excluded.best),attempts=attempts+1', z.id, u.id, score));
                return json(res, { score, passed: score >= 70 });
            }
            if (op === 'session') {
                const title = clean(b.title, 120), starts = Number(b.starts);
                if (!title || !Number.isSafeInteger(starts) || starts <= Date.now() / 1000 || starts > Date.now() / 1000 + 366 * 86400)
                    error(400, 'Choose a future session within one year');
                (await run('INSERT INTO course_sessions(space_id,title,starts,details) VALUES(?,?,?,?)', id, title, starts, clean(b.details, 3000)));
            }
            if (op === 'attendance') {
                const z = (await one('SELECT * FROM course_sessions WHERE id=? AND space_id=?', Number(b.sessionId), id)), uid = Number(b.userId);
                if (!z || z.starts > Date.now() / 1000 || uid === s.owner || !(await courseMember(id, uid)) || (await blocked(u.id, uid)) || !(await one("SELECT 1 FROM users WHERE id=? AND status='active'", uid)) || typeof b.present !== 'boolean')
                    error(400, 'Invalid student or session has not started');
                (await run('INSERT INTO course_attendance VALUES(?,?,?) ON CONFLICT(session_id,user_id) DO UPDATE SET present=excluded.present', z.id, uid, Number(b.present)));
            }
            if (op === 'certificate') {
                if (s.owner === u.id)
                    error(403, 'Instructor cannot issue a certificate to themselves');
                const cert = (await transaction(async () => { const old = (await one('SELECT * FROM course_certificates WHERE space_id=? AND user_id=?', id, u.id)); if (old)
                    return old; if (!(await courseCompletion(id, u.id)).eligible)
                    error(403, 'Complete all lessons and pass assignments and quizzes first'); if (!['Teacher', 'Scholar', 'Institution'].includes(s.owner_badge))
                    error(403, 'Instructor verification required'); (await run('INSERT INTO course_certificates(space_id,user_id,code,student,course,teacher) VALUES(?,?,?,?,?,?)', id, u.id, randomBytes(12).toString('hex'), u.name, s.name, s.owner_name)); return (await one('SELECT * FROM course_certificates WHERE space_id=? AND user_id=?', id, u.id)); }));
                return json(res, { certificate: cert });
            }
            return json(res, { ok: true });
        }
    }
    // Messaging is friends-only for new direct chats and group invitations. No general staff access.
    if (p === '/api/messages/contacts' && m === 'GET')
        return json(res, { people: (await q(`SELECT x.id,x.name,x.avatar,x.badge FROM users x JOIN friends f ON (f.sender=? AND f.recipient=x.id OR f.recipient=? AND f.sender=x.id) WHERE f.status='accepted' AND x.status='active' AND NOT EXISTS(SELECT 1 FROM blocks WHERE (user_id=? AND target=x.id) OR (target=? AND user_id=x.id)) ORDER BY x.name LIMIT 200`, u.id, u.id, u.id, u.id)) });
    if (p === '/api/messages/inbox' && m === 'GET') {
        const chats = (await asyncArray("filter", (await q(`SELECT c.*,(SELECT COUNT(*) FROM messages z WHERE z.conversation_id=c.id AND z.id>cm.last_read AND z.sender<>? AND z.removed=0) unread FROM conversations c JOIN conversation_members cm ON cm.conversation_id=c.id WHERE cm.user_id=? AND cm.active=1 ORDER BY COALESCE((SELECT MAX(z.id) FROM messages z WHERE z.conversation_id=c.id),0) DESC,c.id DESC LIMIT 200`, u.id, u.id)), async (c) => (await chatAllowed(c.id, u.id))));
        return json(res, { chats: (await asyncArray("map", chats, async (c) => ({ id: c.id, kind: c.kind, title: (await chatTitle(c, u.id)), unread: c.unread, last: (await one('SELECT kind,body,created FROM messages WHERE conversation_id=? AND removed=0 ORDER BY id DESC LIMIT 1', c.id)) || null }))), unread: chats.reduce((n, c) => n + c.unread, 0) });
    }
    if (p === '/api/messages/start' && m === 'POST') {
        throttle(req, 'chat-start-' + u.id, 30);
        const b = await body(req), kind = b.kind, title = clean(b.title, 100), ids = Array.isArray(b.members) ? [...new Set(b.members.map(Number))] : [];
        if (!['direct', 'group'].includes(kind) || ids.some(x => !Number.isSafeInteger(x) || x < 1 || x === u.id) || kind === 'direct' && ids.length !== 1 || kind === 'group' && (ids.length < 2 || ids.length > 19 || !title))
            error(400, 'Select valid contacts and a group name.');
        for (const x of ids)
            if (!(await one("SELECT 1 FROM users WHERE id=? AND status='active'", x)) || (await blocked(u.id, x)) || (await friendState(u.id, x)) !== 'accepted')
                error(403, 'You can only start chats with accepted friends.');
        const all = [u.id, ...ids];
        for (const a of all)
            for (const b of all)
                if (a !== b && (await blocked(a, b)))
                    error(403, 'Conversation unavailable.');
        const key = kind === 'direct' ? all.sort((a, b) => a - b).join(':') : null;
        const id = (await transaction(async () => { if (key) {
            const old = (await one('SELECT id FROM conversations WHERE direct_key=?', key));
            if (old)
                return old.id;
        } const id = Number((await run('INSERT INTO conversations(kind,title,owner,direct_key) VALUES(?,?,?,?)', kind, kind === 'group' ? title : '', u.id, key)).lastInsertRowid); for (const x of all)
            (await run('INSERT INTO conversation_members(conversation_id,user_id) VALUES(?,?)', id, x)); return id; }));
        return json(res, { id }, 201);
    }
    let chatMatch = p.match(/^\/api\/messages\/thread\/(\d+)(?:\/(send|voice|read|leave))?$/);
    if (chatMatch) {
        const cid = Number(chatMatch[1]), op = chatMatch[2] || '', c = (await one('SELECT * FROM conversations WHERE id=?', cid));
        if (!c || !(await one('SELECT 1 FROM conversation_members WHERE conversation_id=? AND user_id=? AND active=1', cid, u.id)))
            error(404, 'Conversation unavailable');
        if (op === 'leave' && m === 'POST') {
            if (c.kind !== 'group')
                error(400, 'Only group chats can be left');
            (await run('UPDATE conversation_members SET active=0 WHERE conversation_id=? AND user_id=?', cid, u.id));
            return json(res, { ok: true });
        }
        if (!(await chatAllowed(cid, u.id)))
            error(404, 'Conversation unavailable');
        if (!op && m === 'GET') {
            const before = Number(url.searchParams.get('before') || Number.MAX_SAFE_INTEGER);
            if (!Number.isSafeInteger(before) || before < 1)
                error(400, 'Invalid message cursor');
            const rows = (await q(`SELECT z.id,z.sender,z.kind,CASE WHEN z.removed=1 THEN '' ELSE z.body END body,z.removed,z.created,x.name,x.avatar,CASE WHEN z.removed=0 AND z.voice_key IS NOT NULL THEN 1 ELSE 0 END voice FROM messages z JOIN users x ON x.id=z.sender WHERE z.conversation_id=? AND z.id<? ORDER BY z.id DESC LIMIT 51`, cid, before));
            return json(res, { id: cid, kind: c.kind, title: (await chatTitle(c, u.id)), messages: rows.slice(0, 50).reverse(), more: rows.length > 50, members: (await chatMembers(cid)).map(x => ({ id: x.id, name: x.name })) });
        }
        if (op === 'read' && m === 'POST') {
            const b = await body(req), id = Number(b.id);
            if (!Number.isSafeInteger(id) || id < 0 || id && !(await one('SELECT 1 FROM messages WHERE id=? AND conversation_id=?', id, cid)))
                error(400, 'Invalid read position');
            (await run('UPDATE conversation_members SET last_read=MAX(last_read,?) WHERE conversation_id=? AND user_id=?', id, cid, u.id));
            return json(res, { ok: true });
        }
        if (['send', 'voice'].includes(op) && m === 'POST') {
            throttle(req, 'chat-send-' + u.id, 90);
            if (op === 'send') {
                const b = await body(req), text = clean(b.body, 4000);
                if (!text)
                    error(400, 'Write a message');
                return json(res, { id: (await asyncPlan(db, textMessagePlan({ actor: u.id, conversation: cid, text }))) }, 201);
            }
            return (await withUpload(async () => { if (req.headers['x-vocal-policy'] !== 'accepted')
                error(400, 'Confirm vocal-only content'); const b = await bytes(req, 10 * MiB), mime = mimeOf(b); if (!['audio/mpeg', 'audio/wav', 'audio/ogg'].includes(mime))
                error(400, 'Use a vocal-only MP3, WAV or OGG audio file.'); if (!(await chatAllowed(cid, u.id)))
                error(404, 'Conversation unavailable'); const key = randomBytes(20).toString('hex'); const result = await storeObject('voice/' + key, u, b, mime, req, cid); return json(res, result, 201); }));
        }
    }
    let msgMatch = p.match(/^\/api\/messages\/item\/(\d+)\/(report|remove|audio)$/);
    if (msgMatch) {
        const id = Number(msgMatch[1]), op = msgMatch[2], z = (await one('SELECT * FROM messages WHERE id=?', id));
        if (!z)
            error(404, 'Message unavailable');
        const ownAccess = (await chatAllowed(z.conversation_id, u.id)), reported = staff(u) && !!(await one("SELECT 1 FROM message_reports WHERE message_id=? AND status='open'", id));
        const mayReport = op === 'report' && !!(await one('SELECT 1 FROM conversation_members WHERE conversation_id=? AND user_id=? AND active=1', z.conversation_id, u.id));
        if (!ownAccess && !(op === 'audio' && reported) && !mayReport)
            error(404, 'Message unavailable');
        if (op === 'audio' && ['GET', 'HEAD'].includes(m)) {
            if (z.removed || !z.voice_key)
                error(404, 'Audio unavailable');
            return await deliverObject(req, res, 'voice/' + z.voice_key, z.mime);
        }
        if (op === 'report' && m === 'POST') {
            const b = await body(req), reason = clean(b.reason, 500);
            if (z.sender === u.id || z.removed || !reason)
                error(400, 'Choose a message and provide a reason');
            (await run('INSERT OR IGNORE INTO message_reports(message_id,reporter,reason) VALUES(?,?,?)', id, u.id, reason));
            return json(res, { ok: true });
        }
        if (op === 'remove' && m === 'POST') {
            if (z.sender !== u.id)
                error(403, 'Only the sender may remove this message');
            (await run('UPDATE messages SET removed=1 WHERE id=?', id));
            return json(res, { ok: true });
        }
    }
    if (p === '/api/admin/message-reports' && m === 'GET') {
        if (!staff(u))
            error(403, 'Staff only');
        return json(res, { reports: (await q(`SELECT r.*,z.kind,CASE WHEN z.removed=1 THEN '' ELSE z.body END body,z.removed,CASE WHEN z.voice_key IS NOT NULL AND z.removed=0 THEN 1 ELSE 0 END voice,x.name sender,y.name reporter_name FROM message_reports r JOIN messages z ON z.id=r.message_id JOIN users x ON x.id=z.sender JOIN users y ON y.id=r.reporter WHERE r.status='open' ORDER BY r.id LIMIT 100`)) });
    }
    let reportMatch = p.match(/^\/api\/admin\/message-reports\/(\d+)$/);
    if (reportMatch && m === 'POST') {
        if (!staff(u))
            error(403, 'Staff only');
        const b = await body(req), r = (await one("SELECT r.*,z.sender FROM message_reports r JOIN messages z ON z.id=r.message_id WHERE r.id=? AND r.status='open'", Number(reportMatch[1])));
        if (!r)
            error(404, 'Report unavailable');
        if (!['dismiss', 'remove'].includes(b.action))
            error(400, 'Invalid decision');
        (await transaction(async () => { if (b.action === 'remove')
            (await run('UPDATE messages SET removed=1 WHERE id=?', r.message_id)); (await run("UPDATE message_reports SET status='closed' WHERE id=?", r.id)); (await audit(u.id, r.sender, 'message report ' + b.action + ' #' + r.id, clean(b.reason, 500))); }));
        return json(res, { ok: true });
    }
    if (p === '/api/logout' && m === 'POST') {
        const t = cookieToken(req);
        if (t)
            (await run('DELETE FROM sessions WHERE token=?', t));
        res.setHeader('Set-Cookie', `session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${process.env.SECURE_COOKIE === '1' ? '; Secure' : ''}`);
        return json(res, { ok: true });
    }
    if (p === '/api/profile' && m === 'POST') {
        const b = await body(req), name = clean(b.name, 70);
        if (!name)
            error(400, 'Name required');
        const photo = async (key) => { if (b[key] === undefined)
            return u[key] || ''; const v = clean(b[key], 40); if (v && !(await one("SELECT 1 FROM media WHERE id=? AND owner=? AND mime LIKE 'image/%'", v, u.id)))
            error(400, 'Choose an image you uploaded'); return v; };
        const nextAvatar = (await photo('avatar')), nextCover = (await photo('cover'));
        if (trustMode === 'review' && u.role !== 'owner' && !nextAvatar)
            error(400, 'A profile photo is required.');
        (await transaction(async () => { (await run('UPDATE users SET name=?,bio=?,avatar=?,cover=?,education=?,location=? WHERE id=?', name, clean(b.bio, 500), nextAvatar, nextCover, clean(b.education ?? u.education, 120), clean(b.location ?? u.location, 100), u.id)); if (trustMode === 'review' && u.role !== 'owner' && (name !== u.name || nextAvatar !== u.avatar)) {
            (await run("UPDATE users SET badge='' WHERE id=?", u.id));
            (await run("UPDATE member_identity SET review_avatar='' WHERE user_id=?", u.id));
            (await run("UPDATE verification SET status='rejected',reason='Profile changed; submit a new review.' WHERE user_id=? AND status='pending'", u.id));
        } }));
        return json(res, { user: (await publicUser((await one('SELECT * FROM users WHERE id=?', u.id)))) });
    }
    if (p === '/api/upload' && m === 'POST') {
        throttle(req, 'upload', 10);
        return (await withUpload(async () => { const b = await bytes(req, 30 * MiB), mime = mimeOf(b); if (!mime)
            error(400, 'Supported formats: JPEG, PNG, WebP, MP4, WebM, MP3, WAV, OGG.'); if (mime.startsWith('image/') && b.length > 10 * MiB)
            error(413, 'Images must be below 10 MB.'); const id = randomBytes(20).toString('hex'); const result = await storeObject('media/' + id, u, b, mime, req); return json(res, result); }));
    }
    if (p === '/api/notifications' && m === 'GET') {
        const items = (await q(`SELECT n.*,u.name,u.avatar FROM notifications n JOIN users u ON u.id=n.actor WHERE n.user_id=? AND u.status='active' AND NOT EXISTS(SELECT 1 FROM blocks WHERE (user_id=? AND target=n.actor) OR (target=? AND user_id=n.actor)) ORDER BY n.id DESC LIMIT 100`, u.id, u.id, u.id));
        return json(res, { items, unread: items.filter(x => !x.seen).length });
    }
    if (p === '/api/notifications/read' && m === 'POST') {
        (await run('UPDATE notifications SET seen=1 WHERE user_id=?', u.id));
        return json(res, { ok: true });
    }
    if (p === '/api/friends' && m === 'GET') {
        const query = friendsQuery(u.id);
        return json(res, { people: (await q(query.sql, ...query.args)) });
    }
    let fm = p.match(/^\/api\/friends\/(\d+)$/);
    if (fm && m === 'POST') {
        const id = Number(fm[1]), b = await body(req);
        return json(res, (await asyncSocial(db, { actor: u.id, target: id, kind: 'friend', action: b.action })));
    }
    let pm = p.match(/^\/api\/profiles\/(\d+)$/);
    if (pm && m === 'GET') {
        const id = Number(pm[1]), t = (await one("SELECT id,name,kind,bio,badge,avatar,cover,education,location FROM users WHERE id=? AND status='active'", id));
        if (!t || (await blocked(u.id, id)))
            error(404, 'Profile unavailable');
        return json(res, { user: { ...t, supporter: !!(await one("SELECT 1 FROM reward_unlocks WHERE user_id=? AND item='supporter'", id)), friend: (await friendState(u.id, id)), following: !!(await one('SELECT 1 FROM follows WHERE user_id=? AND target=?', u.id, id)), followers: (await one('SELECT COUNT(*) AS n FROM follows JOIN users ON users.id=follows.user_id WHERE target=? AND users.status=\'active\'', id)).n } });
    }
    // Short-video discovery: only published and audience-authorized videos, never pending uploads.
    const sharedMatch = p.match(/^\/api\/shared-post\/(\d+)$/);
    if (sharedMatch && m === 'GET') {
        const id = Number(sharedMatch[1]);
        const v = (await one(`${postSelect} WHERE p.id=? AND p.status='published' AND u.status='active' AND ${audience(u.id)} AND ${fresh} AND NOT EXISTS(SELECT 1 FROM blocks WHERE (user_id=? AND target=p.user_id) OR (target=? AND user_id=p.user_id))`, u.id, u.id, id, u.id, u.id));
        if (!v)
            error(404, 'Post unavailable');
        return json(res, { post: v });
    }
    if (p === '/api/shorts' && m === 'GET') {
        const mode = url.searchParams.get('mode') || 'for-you', category = clean(url.searchParams.get('category'), 40);
        if (!['for-you', 'following', 'trending', 'latest'].includes(mode) || category && !categories.includes(category))
            error(400, 'Invalid Shorts filter');
        const uid = u.id, lang = contentLanguage(url.searchParams.get('language'), true);
        const candidates = (await q(`${postSelect} WHERE p.kind='short' AND p.status='published' AND p.expires IS NULL AND u.status='active' AND ${audience(uid)} AND NOT EXISTS(SELECT 1 FROM blocks WHERE (user_id=? AND target=p.user_id) OR (target=? AND user_id=p.user_id)) AND NOT EXISTS(SELECT 1 FROM short_activity WHERE user_id=? AND post_id=p.id AND hidden=1) AND (?='' OR p.category=?) AND (?='' OR p.language=?) AND (?<>'following' OR EXISTS(SELECT 1 FROM follows WHERE user_id=? AND target=p.user_id)) ORDER BY p.id DESC LIMIT 200`, uid, uid, uid, uid, uid, category, category, lang, lang, mode, uid));
        const prefs = new Map((await q(`SELECT p.category,COUNT(*) AS n FROM short_activity a JOIN posts p ON p.id=a.post_id WHERE a.user_id=? AND a.completed=1 AND a.hidden=0 AND a.updated>unixepoch()-2592000 GROUP BY p.category`, uid)).map(x => [x.category, x.n]));
        const stats = db.prepare('SELECT COALESCE(SUM(viewed),0) AS views,COALESCE(SUM(completed),0) AS completions FROM short_activity WHERE post_id=?');
        const mine = db.prepare('SELECT viewed FROM short_activity WHERE user_id=? AND post_id=?');
        const follow = db.prepare('SELECT 1 FROM follows WHERE user_id=? AND target=?');
        const now = Date.now();
        const rows = (await asyncArray("map", candidates, async (v) => { const { views, completions } = (await stats.get(v.id)); const age = Math.max(0, (now - Date.parse(v.created.replace(' ', 'T') + 'Z')) / 86400000) || 0; const recent = 8 / (1 + age); const popularity = Math.log1p(views + v.likes * 2 + completions * 2 + v.comments); let score = recent + popularity; if (mode === 'for-you')
            score += Math.min(5, prefs.get(v.category) || 0) + ((await follow.get(uid, v.user_id)) ? 3 : 0) - ((await mine.get(uid, v.id))?.viewed ? 5 : 0); return { ...v, views, score }; }));
        if (['for-you', 'trending'].includes(mode))
            rows.sort((a, b) => b.score - a.score || b.id - a.id);
        const pending = (await q(`${postSelect} WHERE p.kind='short' AND p.user_id=? AND p.status IN ('pending','rejected') ORDER BY p.id DESC LIMIT 30`, uid, uid, uid));
        return json(res, { posts: rows.slice(0, 80).map(({ score, ...v }) => v), pending });
    }
    let shortMatch = p.match(/^\/api\/shorts\/(\d+)\/activity$/);
    if (shortMatch && m === 'POST') {
        const id = Number(shortMatch[1]), v = (await getPost(id, u));
        if (!v || v.kind !== 'short' || v.status !== 'published' || (await blocked(u.id, v.user_id)) || !(await one(`SELECT 1 FROM posts p WHERE id=? AND ${audience(u.id)} AND ${fresh} AND EXISTS(SELECT 1 FROM users WHERE id=p.user_id AND status='active')`, id)))
            error(404, 'Short unavailable');
        const b = await body(req);
        if (!['view', 'complete', 'hide'].includes(b.event))
            error(400, 'Invalid activity');
        if (b.event === 'hide') {
            (await run('INSERT INTO short_activity(user_id,post_id,hidden) VALUES(?,?,1) ON CONFLICT(user_id,post_id) DO UPDATE SET hidden=1,updated=unixepoch()', u.id, id));
        }
        else if (u.id !== v.user_id) {
            (await run('INSERT INTO short_activity(user_id,post_id,viewed,completed) VALUES(?,?,1,?) ON CONFLICT(user_id,post_id) DO UPDATE SET viewed=1,completed=MAX(completed,excluded.completed),updated=unixepoch()', u.id, id, b.event === 'complete' ? 1 : 0));
        }
        return json(res, { ok: true });
    }
    if (p === '/api/watch' && m === 'GET') {
        const mode = url.searchParams.get('mode') || 'discover', cat = clean(url.searchParams.get('category'), 40), search = clean(url.searchParams.get('q'), 100), uid = u.id;
        if (!['discover', 'subscriptions', 'history'].includes(mode) || cat && !categories.includes(cat))
            error(400, 'Invalid video filter');
        let extra = '', args = [];
        const lang = contentLanguage(url.searchParams.get('language'), true);
        if (lang) {
            extra += ' AND p.language=?';
            args.push(lang);
        }
        if (cat) {
            extra += ' AND p.category=?';
            args.push(cat);
        }
        if (search) {
            extra += ' AND (p.title LIKE ? OR p.body LIKE ? OR u.name LIKE ? OR s.name LIKE ?)';
            args.push(...Array(4).fill('%' + search + '%'));
        }
        if (mode === 'subscriptions') {
            extra += ' AND EXISTS(SELECT 1 FROM memberships m WHERE m.space_id=p.space_id AND m.user_id=? AND s.type=\'channel\')';
            args.push(uid);
        }
        if (mode === 'history') {
            extra += ' AND EXISTS(SELECT 1 FROM watch_history h WHERE h.post_id=p.id AND h.user_id=?)';
            args.push(uid);
        }
        const order = mode === 'history' ? `(SELECT updated FROM watch_history h WHERE h.post_id=p.id AND h.user_id=${uid}) DESC,p.id DESC` : 'p.id DESC';
        const posts = (await asyncArray("map", (await videoRows(uid, extra, args, order)), async (v) => ({ ...v, position: (await one('SELECT position FROM watch_history WHERE user_id=? AND post_id=?', uid, v.id))?.position || 0 })));
        return json(res, { posts, pending: mode === 'discover' ? (await q(`${postSelect} WHERE p.kind='video' AND p.user_id=? AND p.status IN ('pending','rejected') ORDER BY p.id DESC LIMIT 50`, uid, uid, uid)) : [] });
    }
    let vm = p.match(/^\/api\/watch\/(\d+)(?:\/(progress))?$/);
    if (vm) {
        const id = Number(vm[1]), v = (await allowedVideo(id, u));
        if (m === 'GET' && !vm[2]) {
            const position = (await one('SELECT position FROM watch_history WHERE user_id=? AND post_id=?', u.id, id))?.position || 0;
            const related = (await videoRows(u.id, 'AND p.id<>? AND (p.category=? OR p.space_id=?)', [id, v.category, v.space_id], 'p.id DESC', 12));
            return json(res, { video: v, position, related, channel: v.space_id && (await channelById(v.space_id, u.id)) || null });
        }
        if (m === 'POST' && vm[2]) {
            const b = await body(req), pos = Number(b.position);
            if (!Number.isFinite(pos) || pos < 0 || pos > 86400)
                error(400, 'Invalid playback position');
            const end = b.ended === true;
            if (u.id !== v.user_id && (pos >= 3 || end))
                (await run('INSERT OR IGNORE INTO video_views VALUES(?,?)', u.id, id));
            (await run('INSERT INTO watch_history(user_id,post_id,position,viewed,updated) VALUES(?,?,?,?,unixepoch()) ON CONFLICT(user_id,post_id) DO UPDATE SET position=excluded.position,viewed=MAX(viewed,excluded.viewed),updated=unixepoch()', u.id, id, end ? 0 : Math.floor(pos), pos >= 3 || end ? 1 : 0));
            return json(res, { ok: true });
        }
    }
    if (p === '/api/watch/history/clear' && m === 'POST') {
        (await run('DELETE FROM watch_history WHERE user_id=?', u.id));
        return json(res, { ok: true });
    }
    if (p === '/api/channels' && m === 'GET') {
        const term = '%' + clean(url.searchParams.get('q'), 100) + '%';
        const ids = (await q(`SELECT s.id FROM spaces s JOIN users u ON u.id=s.owner WHERE s.type='channel' AND u.status='active' AND (s.name LIKE ? OR s.description LIKE ?) AND NOT EXISTS(SELECT 1 FROM blocks WHERE (user_id=? AND target=s.owner) OR (target=? AND user_id=s.owner)) ORDER BY s.id DESC LIMIT 100`, term, term, u.id, u.id));
        return json(res, { channels: (await asyncArray("map", ids, async (x) => (await channelById(x.id, u.id)))) });
    }
    let cm = p.match(/^\/api\/channels\/(\d+)(?:\/(edit|subscribe))?$/);
    if (cm) {
        const id = Number(cm[1]), s = (await allowedChannel(id, u));
        if (m === 'GET' && !cm[2])
            return json(res, { channel: s, posts: (await videoRows(u.id, 'AND p.space_id=?', [id])), playlists: (await q('SELECT * FROM video_playlists WHERE channel_id=? ORDER BY id DESC', id)), pending: s.owner === u.id ? (await q(`${postSelect} WHERE p.space_id=? AND p.user_id=? AND p.kind='video' AND p.status IN ('pending','rejected') ORDER BY p.id DESC`, u.id, u.id, id, u.id)) : [] });
        if (m === 'POST' && cm[2] === 'edit') {
            if (s.owner !== u.id)
                error(403, 'Only channel owner can edit');
            const b = await body(req), name = clean(b.name, 80);
            if (!name)
                error(400, 'Name required');
            (await run('UPDATE spaces SET name=?,description=? WHERE id=?', name, clean(b.description, 1000), id));
            return json(res, { ok: true });
        }
        if (m === 'POST' && cm[2] === 'subscribe') {
            if (s.owner === u.id)
                error(400, 'This is your channel');
            const b = await body(req);
            if (typeof b.active !== 'boolean')
                error(400, 'Choose subscription state');
            if (b.active) {
                const r = (await run('INSERT OR IGNORE INTO memberships VALUES(?,?)', u.id, id));
                if (r.changes)
                    (await notify(s.owner, u.id, 'channel_subscribe'));
            }
            else
                (await run('DELETE FROM memberships WHERE user_id=? AND space_id=?', u.id, id));
            return json(res, { active: b.active });
        }
    }
    if (p === '/api/playlists' && m === 'GET')
        return json(res, { playlists: (await q('SELECT * FROM video_playlists WHERE owner=? AND channel_id IS NULL ORDER BY id DESC', u.id)) });
    if (p === '/api/playlists' && m === 'POST') {
        const b = await body(req), name = clean(b.name, 100), channel = Number(b.channel) || null;
        if (!name)
            error(400, 'Playlist name required');
        if (channel && (await allowedChannel(channel, u)).owner !== u.id)
            error(403, 'Only channel owner can create channel playlists');
        const id = Number((await run('INSERT INTO video_playlists(owner,channel_id,name) VALUES(?,?,?)', u.id, channel, name)).lastInsertRowid);
        return json(res, { id }, 201);
    }
    let lm = p.match(/^\/api\/playlists\/(\d+)(?:\/(add|remove|delete|rename))?$/);
    if (lm) {
        const id = Number(lm[1]), l = (await playlistAccess(id, u));
        if (m === 'GET' && !lm[2])
            return json(res, { playlist: l, posts: (await videoRows(u.id, `AND EXISTS(SELECT 1 FROM playlist_items i WHERE i.playlist_id=? AND i.post_id=p.id) ${l.channel_id ? "AND p.visibility='public' AND p.space_id=" + Number(l.channel_id) : ''}`, [id], `(SELECT i.id FROM playlist_items i WHERE i.playlist_id=${id} AND i.post_id=p.id) ASC`)) });
        if (m === 'POST' && lm[2]) {
            if (l.owner !== u.id)
                error(403, 'Only playlist owner can edit');
            const b = await body(req);
            if (lm[2] === 'add') {
                const v = (await allowedVideo(Number(b.postId), u));
                if (l.channel_id && (v.space_id !== l.channel_id || v.visibility !== 'public' || v.user_id !== u.id))
                    error(400, 'Only public videos from this channel can be added');
                (await run('INSERT OR IGNORE INTO playlist_items(playlist_id,post_id) VALUES(?,?)', id, v.id));
            }
            else if (lm[2] === 'remove')
                (await run('DELETE FROM playlist_items WHERE playlist_id=? AND post_id=?', id, Number(b.postId)));
            else if (lm[2] === 'delete')
                (await transaction(async () => { (await run('DELETE FROM playlist_items WHERE playlist_id=?', id)); (await run('DELETE FROM video_playlists WHERE id=?', id)); }));
            else {
                const name = clean(b.name, 100);
                if (!name)
                    error(400, 'Name required');
                (await run('UPDATE video_playlists SET name=? WHERE id=?', name, id));
            }
            return json(res, { ok: true });
        }
    }
    if (p === '/api/listen' && m === 'GET') {
        const mode = url.searchParams.get('mode') || 'discover', cat = clean(url.searchParams.get('category'), 40), search = clean(url.searchParams.get('q'), 100), uid = u.id;
        if (!['discover', 'following', 'history', 'saved'].includes(mode) || cat && !categories.includes(cat))
            error(400, 'Invalid audio filter');
        let extra = '', args = [];
        const lang = contentLanguage(url.searchParams.get('language'), true);
        if (lang) {
            extra += ' AND p.language=?';
            args.push(lang);
        }
        if (cat) {
            extra += ' AND p.category=?';
            args.push(cat);
        }
        if (search) {
            extra += ' AND (p.title LIKE ? OR p.body LIKE ? OR u.name LIKE ? OR s.name LIKE ?)';
            args.push(...Array(4).fill('%' + search + '%'));
        }
        if (mode === 'following') {
            extra += ' AND (EXISTS(SELECT 1 FROM follows WHERE user_id=? AND target=p.user_id) OR EXISTS(SELECT 1 FROM memberships WHERE user_id=? AND space_id=p.space_id))';
            args.push(uid, uid);
        }
        if (mode === 'history') {
            extra += ' AND EXISTS(SELECT 1 FROM audio_history WHERE user_id=? AND post_id=p.id)';
            args.push(uid);
        }
        if (mode === 'saved') {
            extra += ' AND EXISTS(SELECT 1 FROM saves WHERE user_id=? AND post_id=p.id)';
            args.push(uid);
        }
        const posts = (await asyncArray("map", (await audioRows(uid, extra, args, mode === 'history' ? `(SELECT updated FROM audio_history WHERE user_id=${uid} AND post_id=p.id) DESC,p.id DESC` : 'p.id DESC')), async (a) => ({ ...a, position: (await one('SELECT position FROM audio_history WHERE user_id=? AND post_id=?', uid, a.id))?.position || 0 })));
        return json(res, { posts, pending: mode === 'discover' ? (await q(`${postSelect} WHERE p.kind='audio' AND p.user_id=? AND p.status IN ('pending','rejected') ORDER BY p.id DESC LIMIT 50`, uid, uid, uid)) : [] });
    }
    let am = p.match(/^\/api\/listen\/(\d+)(?:\/(progress))?$/);
    if (am) {
        const a = (await allowedAudio(Number(am[1]), u));
        if (m === 'GET' && !am[2])
            return json(res, { audio: a, position: (await one('SELECT position FROM audio_history WHERE user_id=? AND post_id=?', u.id, a.id))?.position || 0 });
        if (m === 'POST' && am[2]) {
            const b = await body(req), pos = b.position;
            if (typeof pos !== 'number' || !Number.isFinite(pos) || pos < 0 || pos > 86400)
                error(400, 'Invalid playback position');
            (await run('INSERT INTO audio_history(user_id,post_id,position,updated) VALUES(?,?,?,unixepoch()) ON CONFLICT(user_id,post_id) DO UPDATE SET position=excluded.position,updated=unixepoch()', u.id, a.id, b.ended === true ? 0 : Math.floor(pos)));
            return json(res, { ok: true });
        }
    }
    if (p === '/api/listen/history/clear' && m === 'POST') {
        (await run('DELETE FROM audio_history WHERE user_id=?', u.id));
        return json(res, { ok: true });
    }
    if (p === '/api/audio-playlists' && m === 'GET')
        return json(res, { playlists: (await q('SELECT * FROM audio_playlists WHERE owner=? ORDER BY id DESC', u.id)) });
    if (p === '/api/audio-playlists' && m === 'POST') {
        const b = await body(req), name = clean(b.name, 100);
        if (!name)
            error(400, 'Playlist name required');
        return json(res, { id: Number((await run('INSERT INTO audio_playlists(owner,name) VALUES(?,?)', u.id, name)).lastInsertRowid) }, 201);
    }
    let al = p.match(/^\/api\/audio-playlists\/(\d+)(?:\/(add|remove|rename|delete))?$/);
    if (al) {
        const id = Number(al[1]), l = (await audioList(id, u));
        if (m === 'GET' && !al[2])
            return json(res, { playlist: l, posts: (await audioRows(u.id, 'AND EXISTS(SELECT 1 FROM audio_playlist_items WHERE playlist_id=? AND post_id=p.id)', [id], `(SELECT id FROM audio_playlist_items WHERE playlist_id=${id} AND post_id=p.id) ASC`)) });
        if (m === 'POST' && al[2]) {
            const b = await body(req);
            if (al[2] === 'add') {
                const a = (await allowedAudio(Number(b.postId), u));
                (await run('INSERT OR IGNORE INTO audio_playlist_items(playlist_id,post_id) VALUES(?,?)', id, a.id));
            }
            else if (al[2] === 'remove')
                (await run('DELETE FROM audio_playlist_items WHERE playlist_id=? AND post_id=?', id, Number(b.postId)));
            else if (al[2] === 'delete')
                (await transaction(async () => { (await run('DELETE FROM audio_playlist_items WHERE playlist_id=?', id)); (await run('DELETE FROM audio_playlists WHERE id=?', id)); }));
            else {
                const name = clean(b.name, 100);
                if (!name)
                    error(400, 'Playlist name required');
                (await run('UPDATE audio_playlists SET name=? WHERE id=?', name, id));
            }
            return json(res, { ok: true });
        }
    }
    if (p === '/api/feed' && m === 'GET') {
        const f = feedQuery(u.id, url.searchParams);
        return json(res, feedPage((await q(f.sql, ...f.args)), f.limit));
    }
    if (p === '/api/posts' && m === 'POST') {
        throttle(req, 'post', 15);
        const b = await body(req), kind = clean(b.kind, 20), category = clean(b.category, 40), txt = clean(b.body, 5000), media = clean(b.media, 60) || null, space = Number(b.space) || null;
        if (!['text', 'photo', 'short', 'video', 'audio'].includes(kind) || !categories.includes(category))
            error(400, 'Choose a valid post type and category');
        if (b.policy !== true)
            error(400, 'Accept the content policy');
        if (!txt && !media)
            error(400, 'Add content');
        if (kind !== 'text' && !media)
            error(400, 'Select a media file');
        if (kind === 'text' && media)
            error(400, 'Select a media post type');
        if (media) {
            const f = (await one('SELECT * FROM media WHERE id=? AND owner=?', media, u.id));
            if (!f || !(kind === 'photo' ? f.mime.startsWith('image/') : kind === 'audio' ? f.mime.startsWith('audio/') : f.mime.startsWith('video/')))
                error(400, 'File type does not match post');
        }
        if (space) {
            const sp = (await one("SELECT s.* FROM spaces s JOIN users o ON o.id=s.owner WHERE s.id=? AND o.status='active'", space));
            if (!sp || (await blocked(u.id, sp.owner)) || (['page', 'group'].includes(sp.type) ? !(await communityPublish(sp, u.id)) : sp.owner !== u.id))
                error(403, 'You cannot publish to this space');
            if (sp.type === 'course') {
                (await courseAccess(space, u));
                courseTeach(sp, u);
            }
        }
        const story = b.story === true;
        if (story && (kind !== 'photo' || space))
            error(400, 'Stories currently support personal photos only');
        const visibility = b.visibility || 'public';
        if (!['public', 'followers', 'friends', 'private'].includes(visibility))
            error(400, 'Invalid audience');
        const flags = postSafetyFlags(textFlags(txt + ' ' + clean(b.title, 150)),kind,mediaSafetyConfig);
        const status = (await instant()) && !flags.length && ['text', 'photo'].includes(kind) ? 'published' : 'pending';
        const result = (await asyncPlan(db, postPlan({ actor: u.id, space, kind, category, txt, media, status, visibility, expires: story ? Math.floor(Date.now() / 1000) + 86400 : null, title: ['video', 'audio'].includes(kind) ? clean(b.title, 150) : '', language: contentLanguage(b.language), flags })));
        return json(res, result, 201);
    }
    let match = p.match(/^\/api\/posts\/(\d+)\/(like|save|comments|report|report-comment|delete|edit)$/);
    if (match) {
        const id = Number(match[1]), op = match[2], post = (await getPost(id, u));
        if (!post)
            error(404, 'Post not found');
        if (op === 'comments' && m === 'GET')
            return json(res, { comments: (await q(`SELECT c.*,u.name,u.badge FROM comments c JOIN users u ON u.id=c.user_id WHERE post_id=? AND u.status='active' AND (c.status='published' OR (c.user_id=? AND c.status='pending')) AND NOT EXISTS(SELECT 1 FROM blocks WHERE (user_id=? AND target=c.user_id) OR (target=? AND user_id=c.user_id)) ORDER BY c.id`, id, u.id, u.id, u.id)) });
        if (m !== 'POST')
            error(405, 'Method not allowed');
        if (op === 'edit') {
            if (post.user_id !== u.id || !['published', 'pending'].includes(post.status))
                error(403, 'Not allowed');
            const b = await body(req), txt = clean(b.body, 5000);
            if (!txt && !post.media)
                error(400, 'Add content');
            const visibility = b.visibility || post.visibility;
            if (!['public', 'followers', 'friends', 'private'].includes(visibility))
                error(400, 'Invalid audience');
            const title = ['video', 'audio'].includes(post.kind) ? clean(b.title ?? post.title, 150) : '', flags = postSafetyFlags(textFlags(txt + ' ' + title),post.kind,mediaSafetyConfig);
            (await transaction(async () => { (await run('UPDATE posts SET body=?,visibility=?,title=?,status=?,language=? WHERE id=?', txt, visibility, title, (await instant()) && !flags.length && ['text', 'photo'].includes(post.kind) ? 'published' : 'pending', contentLanguage(b.language ?? post.language), id)); (await recordCheck('post', id, flags, post.kind)); }));
            return json(res, { ok: true });
        }
        if (op === 'delete') {
            if (post.user_id !== u.id && !staff(u))
                error(403, 'Not allowed');
            (await run("UPDATE posts SET status='removed' WHERE id=?", id));
            if (post.user_id !== u.id)
                (await audit(u.id, post.user_id, 'remove post #' + id, 'Staff content removal'));
            return json(res, { ok: true });
        }
        if (post.status !== 'published')
            error(400, 'Post is not published');
        if (['like', 'save'].includes(op))
            return json(res, (await asyncPlan(db, engagementPlan({ actor: u.id, postId: id, op }))));
        const b = await body(req), txt = clean(b.body || b.reason, 1000);
        if (!txt)
            error(400, 'Enter a message');
        const flags = op === 'comments' ? textFlags(txt) : [], status = (await instant()) && !flags.length ? 'published' : 'pending';
        return json(res, (await asyncPlan(db, engagementPlan({ actor: u.id, postId: id, op, txt, flags, status, commentId: Number(b.commentId) }))));
    }
    if (p === '/api/people' && m === 'GET') {
        const query = peopleQuery(u.id, clean(url.searchParams.get('q'), 100));
        return json(res, { people: (await q(query.sql, ...query.args)) });
    }
    match = p.match(/^\/api\/people\/(\d+)\/(follow|block)$/);
    if (match && m === 'POST') {
        return json(res, (await asyncSocial(db, { actor: u.id, target: Number(match[1]), kind: match[2] })));
    }
    if (p === '/api/communities' && m === 'GET') {
        const type = url.searchParams.get('type'), term = '%' + clean(url.searchParams.get('q'), 100) + '%';
        if (!['page', 'group'].includes(type))
            error(400, 'Choose pages or groups');
        return json(res, { spaces: (await asyncArray("map", (await asyncArray("filter", (await q("SELECT s.*,o.name AS owner_name,o.badge AS owner_badge FROM spaces s JOIN users o ON o.id=s.owner WHERE s.type=? AND o.status='active' AND (s.name LIKE ? OR s.description LIKE ?) ORDER BY s.id DESC LIMIT 100", type, term, term)), async (s) => !(await blocked(u.id, s.owner)))), async (s) => (await communitySummary(s, u)))) });
    }
    let cc = p.match(/^\/api\/communities\/(\d+)(?:\/(join|settings|members|request|member|event|rsvp|cancel-event|pin|remove-post))?$/);
    if (cc) {
        const s = (await community(Number(cc[1]), u)), id = s.id, op = cc[2], manage = (await communityManage(s, u.id)), read = (await communityRead(s, u.id));
        if (m === 'GET' && !op) {
            const events = read ? (await q(`SELECT e.*,EXISTS(SELECT 1 FROM community_rsvp WHERE event_id=e.id AND user_id=?) AS going,(SELECT COUNT(*) FROM community_rsvp r JOIN users x ON x.id=r.user_id WHERE r.event_id=e.id AND x.status='active') AS attendees FROM community_events e WHERE e.space_id=? AND e.cancelled=0 ORDER BY e.starts LIMIT 100`, u.id, id)) : [];
            const pin = read ? (await one('SELECT post_id FROM community_pins WHERE space_id=?', id))?.post_id : null;
            return json(res, { space: (await communitySummary(s, u)), events, pin: pin || null });
        }
        if (m === 'GET' && op === 'members') {
            if (!read || !(await communityMember(s, u.id)))
                error(403, 'Join to view members');
            return json(res, { members: (await asyncArray("map", (await asyncArray("filter", (await q("SELECT x.id,x.name,x.avatar,x.badge FROM memberships m JOIN users x ON x.id=m.user_id WHERE m.space_id=? AND x.status='active' ORDER BY x.name LIMIT 200", id)), async (x) => !(await blocked(u.id, x.id)))), async (x) => ({ ...x, role: (await communityRole(s, x.id)) }))), requests: manage ? (await asyncArray("filter", (await q("SELECT x.id,x.name,x.avatar FROM community_requests r JOIN users x ON x.id=r.user_id WHERE r.space_id=? AND x.status='active' ORDER BY r.created LIMIT 100", id)), async (x) => !(await blocked(u.id, x.id)))) : [] });
        }
        if (m !== 'POST' || !op)
            error(405, 'Method not allowed');
        const b = await body(req);
        if (op === 'join')
            return json(res, (await asyncPlan(db, communityPlan({ actor: u.id, op: 'community-join', spaceId: id }))));
        if (op === 'rsvp') {
            if (!read)
                error(403, 'Join this community first');
            if (!(await one('SELECT 1 FROM community_events WHERE id=? AND space_id=? AND cancelled=0 AND starts>unixepoch()', Number(b.eventId), id)))
                error(404, 'Upcoming event unavailable');
            if (b.active === true)
                (await run('INSERT OR IGNORE INTO community_rsvp VALUES(?,?)', Number(b.eventId), u.id));
            else if (b.active === false)
                (await run('DELETE FROM community_rsvp WHERE event_id=? AND user_id=?', Number(b.eventId), u.id));
            else
                error(400, 'Invalid RSVP');
            return json(res, { ok: true });
        }
        if (!manage)
            error(403, 'Community administrator required');
        if (op === 'settings') {
            const name = clean(b.name, 80);
            if (!name)
                error(400, 'Name required');
            const privacy = s.type === 'group' && b.privacy === 'private' ? 'private' : 'public';
            if (privacy !== s.privacy && s.owner !== u.id)
                error(403, 'Only the owner can change privacy');
            if (s.privacy === 'private' && privacy === 'public')
                error(400, 'Private groups cannot be made public in this release');
            (await run('UPDATE spaces SET name=?,description=?,rules=?,privacy=?,posting=? WHERE id=?', name, clean(b.description, 1000), clean(b.rules, 2000), privacy, s.type === 'group' && b.posting !== 'admins' ? 'members' : 'admins', id));
        }
        else if (op === 'request')
            return json(res, (await asyncPlan(db, communityPlan({ actor: u.id, op: 'request', spaceId: id, target: Number(b.userId), action: b.action }))));
        else if (op === 'member') {
            const target = Number(b.userId), role = (await communityRole(s, target));
            if (target === s.owner || target === u.id || !(await communityMember(s, target)))
                error(403, 'Protected or missing member');
            if (b.action === 'remove') {
                if (role === 'admin' && s.owner !== u.id)
                    error(403, 'Only owner can remove an administrator');
                (await transaction(async () => { (await run('DELETE FROM community_roles WHERE space_id=? AND user_id=?', id, target)); (await run('DELETE FROM memberships WHERE space_id=? AND user_id=?', id, target)); (await run('DELETE FROM community_rsvp WHERE user_id=? AND event_id IN (SELECT id FROM community_events WHERE space_id=?)', target, id)); }));
            }
            else if (['admin', 'member'].includes(b.action) && s.owner === u.id) {
                if (b.action === 'admin')
                    (await run("INSERT INTO community_roles VALUES(?,?,'admin') ON CONFLICT(space_id,user_id) DO UPDATE SET role='admin'", id, target));
                else
                    (await run('DELETE FROM community_roles WHERE space_id=? AND user_id=?', id, target));
            }
            else
                error(403, 'Only owner can change roles');
        }
        else if (op === 'event') {
            const title = clean(b.title, 120), starts = Number(b.starts);
            if (!title || !Number.isSafeInteger(starts) || starts <= Date.now() / 1000)
                error(400, 'Title and future date required');
            (await run('INSERT INTO community_events(space_id,creator,title,description,starts,location) VALUES(?,?,?,?,?,?)', id, u.id, title, clean(b.description, 2000), starts, clean(b.location, 200)));
        }
        else if (op === 'cancel-event') {
            (await run('UPDATE community_events SET cancelled=1 WHERE id=? AND space_id=?', Number(b.eventId), id));
        }
        else if (op === 'pin') {
            const pid = Number(b.postId);
            if (!pid)
                (await run('DELETE FROM community_pins WHERE space_id=?', id));
            else {
                if (!(await one("SELECT 1 FROM posts WHERE id=? AND space_id=? AND status='published' AND visibility='public'", pid, id)))
                    error(400, 'Choose a published community post');
                (await run('INSERT INTO community_pins VALUES(?,?) ON CONFLICT(space_id) DO UPDATE SET post_id=excluded.post_id', id, pid));
            }
        }
        else if (op === 'remove-post') {
            const pid = Number(b.postId);
            if (!(await one('SELECT 1 FROM posts WHERE id=? AND space_id=?', pid, id)))
                error(404, 'Post unavailable');
            (await run("UPDATE posts SET status='removed' WHERE id=?", pid));
            (await run('DELETE FROM community_pins WHERE space_id=? AND post_id=?', id, pid));
        }
        else
            error(400, 'Unknown action');
        return json(res, { ok: true });
    }
    if (p === '/api/spaces' && m === 'GET') {
        const type = url.searchParams.get('type') || '';
        return json(res, { spaces: (await asyncArray("filter", (await q(`SELECT s.*,u.name AS owner_name,u.badge,EXISTS(SELECT 1 FROM memberships WHERE user_id=? AND space_id=s.id) AS joined,(SELECT COUNT(*) FROM memberships WHERE space_id=s.id) AS members FROM spaces s JOIN users u ON u.id=s.owner WHERE u.status='active' AND NOT EXISTS(SELECT 1 FROM course_settings ce WHERE ce.space_id=s.id AND ce.paused=1) AND (?='' OR s.type=?) ORDER BY s.id DESC LIMIT 100`, u.id, type, type)), async (s) => !(await blocked(u.id, s.owner)))) });
    }
    if (p === '/api/spaces' && m === 'POST') {
        const b = await body(req);
        return json(res, (await asyncPlan(db, communityPlan({ actor: u.id, op: 'create', type: clean(b.type, 20), name: clean(b.name, 80), description: clean(b.description, 1000), privacy: b.privacy, posting: b.posting === 'admins' ? 'admins' : 'members', rules: clean(b.rules, 2000) }))), 201);
    }
    match = p.match(/^\/api\/spaces\/(\d+)\/(join|lessons)$/);
    if (match) {
        const id = Number(match[1]), s = (await one('SELECT * FROM spaces WHERE id=?', id));
        if (!s || !(await one("SELECT 1 FROM users WHERE id=? AND status='active'", s.owner)))
            error(404, 'Space not found');
        if (s.type === 'course')
            (await courseAccess(id, u));
        if (match[2] === 'join' && m === 'POST')
            return json(res, (await asyncPlan(db, communityPlan({ actor: u.id, op: 'join', spaceId: id }))));
        if (match[2] === 'lessons' && s.type === 'course') {
            if (m === 'GET') {
                (await courseStudy(s, u));
                return json(res, { lessons: (await q('SELECT l.*,EXISTS(SELECT 1 FROM progress WHERE user_id=? AND lesson_id=l.id) AS complete FROM lessons l WHERE space_id=? ORDER BY id', u.id, id)) });
            }
            if (m === 'POST') {
                const b = await body(req);
                return json(res, (await asyncPlan(db, communityPlan({ actor: u.id, op: 'lesson', spaceId: id, title: clean(b.title, 120), body: clean(b.body, 10000) }))));
            }
        }
    }
    match = p.match(/^\/api\/lessons\/(\d+)\/complete$/);
    if (match && m === 'POST')
        return json(res, (await asyncPlan(db, communityPlan({ actor: u.id, op: 'complete', lessonId: Number(match[1]) }))));
    const introStart = Number((await setting('verification_intro_start')) || 0), introEnd = introStart ? introStart + 30 * 86400000 : 0;
    if (p === '/api/admin/verification-program' && m === 'POST') {
        if (u.role !== 'owner')
            error(403, 'Owner only');
        const b = await body(req);
        if (b.action !== 'start')
            error(400, 'Invalid action');
        if (introStart)
            error(409, 'Introductory period already started');
        (await transaction(async () => { if ((await setting('verification_intro_start')))
            error(409, 'Introductory period already started'); (await setSetting('verification_intro_start', String(Date.now()))); (await audit(u.id, u.id, 'verification program', 'Started 30-day free introductory period')); }));
        return json(res, { ok: true });
    }
    if (p === '/api/admin/verification-decision' && m === 'POST') {
            if (u.role !== 'owner')
                error(403, 'Owner only');
            const b = await body(req), id = Number(b.requestId), action = b.action, reason = clean(b.reason, 500);
            if (!Number.isSafeInteger(id) || id < 1)
                error(400, 'Valid verification request required');
            if (!['approve', 'reject'].includes(action))
                error(400, 'Invalid verification decision');
            if (!reason)
                error(400, 'An administrative reason is required');
            const row = await one('SELECT * FROM verification WHERE id=?', id);
            if (!row)
                error(404, 'Verification request not found');
            if (row.status !== 'pending')
                error(409, 'Verification request has already been reviewed');
            const target = await one('SELECT * FROM users WHERE id=? AND status=?', row.user_id, 'active');
            if (!target)
                error(404, 'Active applicant account not found');
            await transaction(async () => {
                await run("UPDATE verification SET status=?,reason=? WHERE id=? AND status='pending'", action === 'approve' ? 'approved' : 'rejected', reason, id);
                if (action === 'approve') {
                    await run("UPDATE identity_reviews SET method='manual-attestation',reviewer=?,reviewed=CURRENT_TIMESTAMP WHERE verification_id=?", u.id, id);
                    await run('UPDATE users SET badge=? WHERE id=?', row.kind, row.user_id);
                }
                await audit(u.id, row.user_id, 'verification request ' + action + ' #' + id, reason);
            });
            return json(res, { ok: true, status: action === 'approve' ? 'approved' : 'rejected', badge: action === 'approve' ? row.kind : '' });
        }
if (p === '/api/admin/verification-control' && m === 'POST') {
            if (u.role !== 'owner')
                error(403, 'Owner only');
            const b = await body(req), targetId = Number(b.userId), action = b.action, badgeName = clean(b.badge, 30), reason = clean(b.reason, 500);
            if (!Number.isSafeInteger(targetId) || targetId < 1)
                error(400, 'Valid account required');
            if (!['grant', 'revoke'].includes(action))
                error(400, 'Invalid verification action');
            if (!reason)
                error(400, 'An administrative reason is required');
            if (action === 'grant' && !['Member', 'Creator', 'Scholar', 'Teacher', 'Institution', 'Business', 'Founder'].includes(badgeName))
                error(400, 'Choose a supported verification badge');
            if (action === 'revoke' && badgeName)
                error(400, 'A revoke action cannot include a badge');
            const target = await one('SELECT * FROM users WHERE id=?', targetId);
            if (!target || target.status !== 'active')
                error(404, 'Active account not found');
            if (badgeName === 'Founder' && (target.role !== 'owner' || Number(target.id) !== Number(u.id)))
                error(403, 'Founder designation is reserved for the active Owner account');
            let identityDigest = '';
            if (action === 'grant' && badgeName !== 'Founder' && trustMode === 'review' && b.identityChecked === true) {
                if (!target.avatar)
                    error(400, 'Add a profile photo before identity review');
                if (b.identityChecked !== true)
                    error(400, 'Confirm independent identity and credential review first');
                const ref = String(b.personReference || '').trim();
                if (!/^person_[A-Za-z0-9_-]{16,120}$/.test(ref))
                    error(400, 'Use the stable opaque person reference from the independent identity review (person_ plus at least 16 characters). Never use a government ID number.');
                identityDigest = createHash('sha256').update(ref).digest('hex');
                const existing = await one('SELECT user_id FROM member_identity WHERE subject_digest=?', identityDigest), previous = await one('SELECT subject_digest FROM member_identity WHERE user_id=?', targetId);
                if (existing && Number(existing.user_id) !== targetId)
                    error(409, 'This reviewed identity already belongs to another account.');
                if (previous && previous.subject_digest !== identityDigest)
                    error(409, 'Identity reference differs from the original account review. Resolve separately.');
            }
            await transaction(async () => {
                if (identityDigest)
                    await run('INSERT INTO member_identity(user_id,subject_digest,review_name,review_avatar) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET review_name=excluded.review_name,review_avatar=excluded.review_avatar,reviewed=CURRENT_TIMESTAMP', targetId, identityDigest, target.name, target.avatar);
                if (action === 'grant')
                    await run('UPDATE users SET badge=? WHERE id=?', badgeName, targetId);
                else {
                    await run("UPDATE users SET badge='' WHERE id=?", targetId);
                    await run("UPDATE member_identity SET review_avatar='' WHERE user_id=?", targetId);
                }
                await audit(u.id, targetId, 'verification badge ' + (action === 'grant' ? 'granted: ' + badgeName : 'revoked'), reason);
            });
            return json(res, { ok: true, badge: action === 'grant' ? badgeName : '' });
        }
if (p === '/api/verification' && m === 'GET')
        return json(res, { requests: (await q('SELECT * FROM verification WHERE user_id=? ORDER BY id DESC', u.id)), program: { starts: introStart, ends: introEnd, phase: !introStart ? 'preview' : Date.now() < introEnd ? 'introductory' : 'intro-ended', premiumBilling: false } });
    if (p === '/api/verification' && m === 'POST') {
        const b = await body(req), kind = clean(b.kind, 30), statement = clean(b.statement, 2000), doc = clean(b.documentType, 30), country = clean(b.country, 2).toUpperCase();
        if (!['passport', 'national-id', 'driving-licence', 'other'].includes(doc) || !/^[A-Z]{2}$/.test(country) || b.consent !== true)
            error(400, 'Choose document type, two-letter issuing country and consent. Do not submit ID numbers or images.');
        if (trustMode === 'review' && !u.avatar)
            error(400, 'Add a profile photo first.');
        if (!['Member', 'Creator', 'Scholar', 'Teacher', 'Institution', 'Business'].includes(kind) || !statement)
            error(400, 'Choose category and provide credential reference');
        if ((await one("SELECT id FROM verification WHERE user_id=? AND status='pending'", u.id)))
            error(409, 'An application is already pending');
        (await transaction(async () => { const id = Number((await run('INSERT INTO verification(user_id,kind,statement) VALUES(?,?,?)', u.id, kind, statement)).lastInsertRowid); (await run('INSERT INTO identity_reviews(verification_id,document_type,country) VALUES(?,?,?)', id, doc, country)); }));
        return json(res, { ok: true });
    }
    if (p.startsWith('/api/admin/')) {
        if (!staff(u))
            error(403, 'Staff only');
        if (p === '/api/admin/publication') {
            if (!manager(u))
                error(403, 'Administrator only');
            if (m === 'GET')
                return json(res, { mode: (await instant()) ? 'instant' : 'manual' });
            if (m === 'POST') {
                if (u.role !== 'owner')
                    error(403, 'Owner only');
                const b = await body(req);
                if (!['instant', 'manual'].includes(b.mode))
                    error(400, 'Invalid mode');
                (await transaction(async () => { (await setSetting('publication', b.mode)); (await audit(u.id, u.id, 'publication policy', b.mode)); }));
                return json(res, { mode: b.mode });
            }
        }
        if(p==='/api/admin/infrastructure'){
            if(u.role!=='owner')error(403,'Owner only');
            if(m==='POST'){
                const b=await body(req);
                await transaction(async()=>{const current=await auth(req);if(current?.role!=='owner'||current.id!==u.id)error(403,'Owner only');await controls.updatePolicy(b);await audit(u.id,u.id,'infrastructure policy',JSON.stringify({uploadsPaused:b.uploadsPaused,registrationPaused:b.registrationPaused,monthlyMB:b.monthlyMB}));});
            }else if(m!=='GET')error(405,'Method not allowed');
            const policy=await controls.policy(),used=await controls.monthUsage(),disk=statfsSync(data),free=Number(disk.bavail)*Number(disk.bsize),backup=backupReceipt(data);
            return json(res,{policy,registrationOpen:await controls.registrationOpen(),monthlyBytes:used,monthlyLimitBytes:policy.monthlyMB*MiB,uploadSlots,storageFreeBytes:free,process:opsMetrics.snapshot(),backup,alerts:[...(used>=policy.monthlyMB*MiB*.8?['Monthly upload allocation is at least 80% used.']:[]),...(free<1024*MiB?['Local filesystem free space is below 1 GiB.']:[]),...(!backup?['No verified backup receipt recorded.']:[])]});
        }
        if (p === '/api/admin/storage' && m === 'GET') {
            if (u.role !== 'owner')
                error(403, 'Owner only');
            return json(res, { backend: cloud ? 'r2' : 'local', limits, usage: (await usage()), legacyVoiceIncluded: false });
        }
        if (p === '/api/admin/overview' && m === 'GET') {
            const count = async (t, w = '1') => (await one(`SELECT COUNT(*) AS n FROM ${t} WHERE ${w}`)).n;
            return json(res, { users: manager(u) ? (await count('users')) : null, active: manager(u) ? (await count('users', "status='active'")) : null, suspended: manager(u) ? (await count('users', "status='suspended'")) : null, verified: manager(u) ? (await count('users', "badge<>''")) : null, posts: (await count('posts')), pending: (await count('posts', "status='pending'")), reports: (await count('reports', "status='open'")), verification: u.role === 'owner' ? (await count('verification', "status='pending'")) : null, spaces: (await count('spaces')) });
        }
        if (p === '/api/admin/users' && m === 'GET') {
            if (!manager(u))
                error(403, 'User management requires administrator');
            const search = '%' + clean(url.searchParams.get('q'), 160) + '%', page = Math.max(1, Math.min(100000, Math.floor(Number(url.searchParams.get('page')) || 1)));
            return json(res, { users: (await q(`SELECT id,name,email,kind,bio,badge,role,status,created,(SELECT COUNT(*) FROM posts WHERE user_id=users.id) AS posts FROM users WHERE name LIKE ? OR email LIKE ? ORDER BY id DESC LIMIT 25 OFFSET ?`, search, search, (page - 1) * 25)), total: (await one('SELECT COUNT(*) AS n FROM users WHERE name LIKE ? OR email LIKE ?', search, search)).n, page });
        }
        if (p === '/api/admin/audit' && m === 'GET') {
            if (!manager(u))
                error(403, 'Administrator only');
            return json(res, { items: (await q('SELECT a.*,u.name AS actor_name,t.name AS target_name FROM admin_audit a LEFT JOIN users u ON u.id=a.actor LEFT JOIN users t ON t.id=a.target ORDER BY a.id DESC LIMIT 100')) });
        }
        let um = p.match(/^\/api\/admin\/users\/(\d+)$/);
        if (um) {
            if (!manager(u))
                error(403, 'Administrator only');
            const id = Number(um[1]), t = (await one('SELECT * FROM users WHERE id=?', id));
            if (!t)
                error(404, 'Account not found');
            if (m === 'GET')
                return json(res, { user: { ...(await publicUser(t)), status: t.status, created: t.created }, posts: (await q('SELECT * FROM posts WHERE user_id=? ORDER BY id DESC LIMIT 100', id)), spaces: (await q('SELECT * FROM spaces WHERE owner=? ORDER BY id DESC LIMIT 100', id)), comments: (await q('SELECT * FROM comments WHERE user_id=? ORDER BY id DESC LIMIT 100', id)) });
            if (m !== 'POST')
                error(405, 'Method not allowed');
            if (id === u.id || t.role === 'owner' || (u.role !== 'owner' && t.role !== 'member'))
                error(403, 'Protected account');
            const b = await body(req), reason = clean(b.reason, 500);
            if (!reason)
                error(400, 'An administrative reason is required');
            if (['suspend', 'restore', 'revoke_sessions', 'role'].includes(b.action))
                return json(res, (await asyncPlan(db, operationsPlan({ op: 'admin-account', actor: u.id, target: id, action: b.action, role: b.role, reason }))));
            (await transaction(async () => { if (b.action === 'edit') {
                const name = clean(b.name, 70);
                if (!name || !kinds.includes(b.kind))
                    error(400, 'Valid name and account type required');
                (await run('UPDATE users SET name=?,bio=?,kind=? WHERE id=?', name, clean(b.bio, 500), b.kind, id));
                if (trustMode === 'review' && name !== t.name) {
                    (await run("UPDATE member_identity SET review_avatar='' WHERE user_id=?", id));
                    (await run("UPDATE users SET badge='' WHERE id=?", id));
                    (await run("UPDATE verification SET status='rejected',reason='Profile corrected; submit a new review.' WHERE user_id=? AND status='pending'", id));
                }
            }
            else if (b.action === 'clear_images') {
                (await run("UPDATE users SET avatar='',cover='' WHERE id=?", id));
                if (trustMode === 'review') {
                    (await run("UPDATE member_identity SET review_avatar='' WHERE user_id=?", id));
                    (await run("UPDATE users SET badge='' WHERE id=?", id));
                    (await run("UPDATE verification SET status='rejected',reason='Profile photo cleared; submit a new review.' WHERE user_id=? AND status='pending'", id));
                }
            }
            else if (b.action === 'revoke_badge') {
                if (u.role !== 'owner')
                    error(403, 'Owner only');
                (await run("UPDATE users SET badge='' WHERE id=?", id));
                (await run("UPDATE member_identity SET review_avatar='' WHERE user_id=?", id));
            }
            else if (b.action === 'remove_post' || b.action === 'remove_comment') {
                const table = b.action === 'remove_post' ? 'posts' : 'comments';
                if (!(await one(`SELECT 1 FROM ${table} WHERE id=? AND user_id=?`, Number(b.contentId), id)))
                    error(404, 'Content not found');
                (await run(`UPDATE ${table} SET status='removed' WHERE id=?`, Number(b.contentId)));
            }
            else
                error(400, 'Invalid action'); (await audit(u.id, id, b.action + (b.action === 'role' ? ': ' + b.role : b.contentId ? ' #' + Number(b.contentId) : ''), reason)); }));
            return json(res, { ok: true });
        }
        const scanMatch = p.match(/^\/api\/admin\/screening\/(\d+)$/);
        if (scanMatch && m === 'POST') {
            throttle(req, 'moderation-scan-' + u.id, 5);
            return json(res, await scanPending(Number(scanMatch[1])));
        }
        if (p === '/api/admin/queue' && m === 'GET')
            return json(res, { mediaSafety:mediaSafety.status(), posts: (await asyncArray("map", (await q("SELECT p.*,u.name FROM posts p JOIN users u ON u.id=p.user_id WHERE p.status='pending' ORDER BY p.id")), async (x) => (await attachCheck('post', x)))), comments: (await asyncArray("map", (await q("SELECT c.*,u.name FROM comments c JOIN users u ON u.id=c.user_id WHERE c.status='pending' ORDER BY c.id")), async (x) => (await attachCheck('comment', x)))), verification: u.role === 'owner' ? (await q("SELECT v.*,u.name,u.avatar,ir.document_type,ir.country,ir.method FROM verification v JOIN users u ON u.id=v.user_id LEFT JOIN identity_reviews ir ON ir.verification_id=v.id WHERE v.status='pending' ORDER BY v.id")) : [], reports: (await q("SELECT r.*,u.name,p.body AS post_body,p.media,p.kind,(SELECT body FROM comments WHERE id=r.comment_id) AS comment_body FROM reports r JOIN users u ON u.id=r.user_id JOIN posts p ON p.id=r.post_id WHERE r.status='open' ORDER BY r.id")) });
        match = p.match(/^\/api\/admin\/(posts|comments|verification|reports)\/(\d+)$/);
        if (match && m === 'POST') {
            const table = match[1], id = Number(match[2]), b = await body(req), action = b.action;
            if (!['approve', 'reject'].includes(action))
                error(400, 'Invalid decision');
            const row = (await one(`SELECT * FROM ${table} WHERE id=?`, id));
            if (!row)
                error(404, 'Not found');
            if (table === 'verification') {
                if (u.role !== 'owner')
                    error(403, 'Owner only');
                if (action === 'approve' && (b.identityChecked !== true || !clean(b.reason, 500)))
                    error(400, 'Confirm independent identity and credential review first');
                const target = (await one('SELECT * FROM users WHERE id=?', row.user_id));
                if (row.user_id === u.id || target?.role === 'owner' || (u.role !== 'owner' && target?.role !== 'member'))
                    error(403, 'Independent verification review required');
                if (row.status !== 'pending')
                    error(409, 'Already reviewed');
                (await transaction(async () => { if (action === 'approve' && trustMode === 'review') {
                    if (!target?.avatar || target.status !== 'active')
                        error(400, 'Active account and profile photo required');
                    const ref = String(b.personReference || '').trim();
                    if (!/^person_[A-Za-z0-9_-]{16,120}$/.test(ref))
                        error(400, 'Use the stable opaque person reference from the independent identity review (person_ plus at least 16 characters). Never use a government ID number.');
                    const digest = createHash('sha256').update(ref).digest('hex');
                    const existing = (await one('SELECT user_id FROM member_identity WHERE subject_digest=?', digest)), previous = (await one('SELECT subject_digest FROM member_identity WHERE user_id=?', row.user_id));
                    if (existing && existing.user_id !== row.user_id)
                        error(409, 'This reviewed identity already belongs to another account.');
                    if (previous && previous.subject_digest !== digest)
                        error(409, 'Identity reference differs from the original account review. Resolve separately.');
                    (await run('INSERT INTO member_identity(user_id,subject_digest,review_name,review_avatar) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET review_name=excluded.review_name,review_avatar=excluded.review_avatar,reviewed=CURRENT_TIMESTAMP', row.user_id, digest, target.name, target.avatar));
                } (await run('UPDATE verification SET status=?,reason=? WHERE id=?', action === 'approve' ? 'approved' : 'rejected', clean(b.reason, 500), id)); if (action === 'approve') {
                    (await run("UPDATE identity_reviews SET method='manual-attestation',reviewer=?,reviewed=CURRENT_TIMESTAMP WHERE verification_id=?", u.id, id));
                    (await run('UPDATE users SET badge=? WHERE id=?', row.kind, row.user_id));
                } }));
            }
            else if (table === 'reports') {
                (await run("UPDATE reports SET status='closed' WHERE id=?", id));
                if (action === 'reject') {
                    if (row.comment_id)
                        (await run("UPDATE comments SET status='removed' WHERE id=?", row.comment_id));
                    else
                        (await run("UPDATE posts SET status='removed' WHERE id=?", row.post_id));
                }
            }
            else {
                const c = (await one('SELECT flags FROM moderation_checks WHERE entity=? AND entity_id=?', table === 'posts' ? 'post' : 'comment', id));
                if (action === 'approve' && row.status === 'pending' && ((table === 'posts' && isAV(row.kind)) || JSON.parse(c?.flags || '[]').length) && !clean(b.reason, 500))
                    error(400, 'Record manual content review before approval');
                (await run(`UPDATE ${table} SET status=? WHERE id=? AND status='pending'`, action === 'approve' ? 'published' : 'rejected', id));
            }
            (await audit(u.id, row.user_id, table + ' ' + action + ' #' + id, clean(b.reason, 500)));
            return json(res, { ok: true });
        }
    }
    error(404, 'Endpoint not found');
}
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
// v0.16: additive indexes for frequently executed visibility and activity queries.
const servePublic = staticDelivery(join(root, 'public'), types, ['index.html', 'app.js', 'i18n.js', 'style.css', 'manifest.webmanifest', 'icon.svg', 'sw.js', 'install.html', 'install.js', 'install.css', 'app-icon-192.png', 'app-icon-512.png', 'brand/icon-maskable-512.png', 'apple-touch-icon.png', 'kids.html', 'kids.js', 'kids.css']);
const handleRequest = async (req, res) => {
    try {
        if (req.headers['x-platform-full-web'] !== process.env.PG_COMPAT_SECRET || !process.env.PG_COMPAT_SECRET)
            error(403, 'Private rehearsal only');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(), payment=()');
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
        if (configuredOrigin && req.headers.host !== new URL(configuredOrigin).host)
            error(421, 'Unexpected host');
        if (configuredOrigin)
            res.setHeader('Strict-Transport-Security', 'max-age=86400');
        const url = new URL(req.url, 'http://local');
        if ((await kidSession(req)) && ['/', '/index.html', '/install.html'].includes(url.pathname)) {
            res.writeHead(303, { 'Location': '/kids.html', 'Cache-Control': 'no-store' });
            return res.end();
        }
        if (url.pathname === '/healthz' && req.method === 'GET') {
            (await one('SELECT 1 AS ok'));
            return json(res, { ok: true, mode: stage, version: '0.25.0' });
        }
        if (url.pathname === '/downloads/android.apk') {
            if (!['GET', 'HEAD'].includes(req.method))
                error(405, 'Method not allowed');
            if (!hostedApkUrl || (await setting('release_androidApk')) !== hostedApkUrl || !apkAvailable())
                error(404, 'APK not released');
            return sendFile(req, res, apkFile, 'application/vnd.android.package-archive', { 'Content-Disposition': 'attachment; filename="community-android.apk"', 'Cache-Control': 'no-store' });
        }
        if (url.pathname === '/api/webhooks/razorpay-test' && req.method === 'POST')
            return await gatewayWebhook(req, res);
        if (url.pathname.startsWith('/api/'))
            return await api(req, res, url);
        const mt = url.pathname.match(/^\/media\/([a-f0-9]{40})$/);
        if (mt) {
            const u = (await auth(req)), f = (await one('SELECT * FROM media WHERE id=?', mt[1]));
            if (!u || !f || trustRequired(u) && u.id !== f.owner || !(staff(u) || u.id === f.owner || (await one(`SELECT 1 FROM users WHERE id=? AND status='active' AND (avatar=? OR cover=?) AND NOT EXISTS(SELECT 1 FROM blocks WHERE (user_id=? AND target=users.id) OR (target=? AND user_id=users.id))`, f.owner, f.id, f.id, u.id, u.id)) || (await one(`SELECT 1 FROM posts p WHERE media=? AND status='published' AND ${audience(u.id)} AND ${fresh} AND EXISTS(SELECT 1 FROM users WHERE id=p.user_id AND status='active') AND NOT EXISTS(SELECT 1 FROM blocks WHERE (user_id=? AND target=p.user_id) OR (target=? AND user_id=p.user_id))`, f.id, u.id, u.id))))
                error(404, 'Media not found');
            return await deliverObject(req, res, 'media/' + f.id, f.mime);
        }
        const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
        if (!servePublic(req, res, name))
            error(404, 'Not found');
    }
    catch (e) {
        if (!res.headersSent)
            json(res, { error: e.status ? e.message : 'Unexpected server error' }, e.status || 500);
        else
            res.end();
        if (!e.status)
            console.error(e);
    }
};
const server = http.createServer(process.env.PG_ASYNC_SQLITE_CONTROL==='1' ? serialRequests(handleRequest) : handleRequest);
server.prependListener('request',(_req,res)=>opsMetrics.observe(res));
if (['admin', 'owner'].includes(process.argv[2])) {
    const requested = process.argv[2], email = clean(process.argv[3], 160).toLowerCase();
    if (!(await one('SELECT id FROM users WHERE email=?', email))) {
        console.error('Register this account first.');
        process.exit(1);
    }
    const target = (await one('SELECT * FROM users WHERE email=?', email));
    if (target.status !== 'active') {
        console.error('Restore the account first.');
        process.exit(1);
    }
    (await transaction(async () => { const existing = (await one("SELECT id FROM users WHERE role='owner'")); if (requested === 'owner' && existing && existing.id !== target.id)
        error(409, 'Owner already configured.'); if (requested === 'admin' && existing)
        error(403, 'Use the owner dashboard to manage administrators.'); (await run('UPDATE users SET role=? WHERE id=?', requested, target.id)); (await audit(target.id, target.id, 'local ' + requested + ' setup', 'Local terminal owner setup')); }));
    console.log((requested === 'owner' ? 'Super Admin' : 'Administrator') + ' enabled for ' + email);
    (await db.close());
}
else {
    (await run("UPDATE live_rooms SET status='ended',ended=unixepoch() WHERE status='live'"));
    server.requestTimeout = 120000;
    server.headersTimeout = 15000;
    server.keepAliveTimeout = 5000;
    server.maxHeadersCount = 100;
    server.listen(port, host, () => console.log(`Platform running at http://${host === '::1' ? '[::1]' : host}:${port} (${stage})`));
    let closing = false;
    for (const sig of ['SIGINT', 'SIGTERM'])
        process.on(sig, () => { if (closing)
            return; closing = true; server.close(async () => { (await db.close()); process.exit(0); }); server.closeIdleConnections?.(); setTimeout(() => { server.closeAllConnections?.(); process.exit(1); }, 10000).unref(); });
}
