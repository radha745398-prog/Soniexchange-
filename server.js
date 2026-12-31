const express = require('express');
const cors = require('cors');
const session = require('express-session');
const { doc, getDoc, setDoc, updateDoc } = require('firebase/firestore');
const { db } = require('./config/firebase');
const { initTelegramBot } = require('./services/telegramBot');
const setupAuthRoutes = require('./routes/authRoutes');
const setupAdminRoutes = require('./routes/adminRoutes');
const setupApiRoutes = require('./routes/apiRoutes');

const app = express();

const ALLOWED_CLIENT_ORIGINS = new Set([
  'https://soniexchange-client.onrender.com',
  'https://soniexchange-1.onrender.com'
]);

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_CLIENT_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  } else if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  } else {
    res.setHeader('Access-Control-Allow-Origin', 'https://soniexchange-client.onrender.com');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

app.use(cors({
  origin: (origin, callback) => callback(null, true),
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use(session({
  secret: 'soniexchange_secure_key_2026',
  resave: false,
  saveUninitialized: false,
  cookie: { secure: false }
}));

// Initialize Telegram Bot Instance
let botInstance = null;
const getBotInstance = () => {
  if (!botInstance) {
    botInstance = initTelegramBot(db);
  }
  return botInstance;
};
getBotInstance();

function roundPts(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Number(Math.max(0, num).toFixed(2));
}

// Ensure user document exists with balance & exposure fields
async function ensureUserWalletDoc(username, role = 'Client') {
  const cleanName = String(username || '').trim();
  if (!cleanName) return null;

  const userRef = doc(db, 'users', cleanName);
  const snap = await getDoc(userRef);

  if (!snap.exists()) {
    const newUser = {
      username: cleanName,
      role,
      balance: 0,
      points: 0,
      exposure: 0,
      pnl: 0,
      userActive: true,
      betActive: true,
      createdAt: new Date().toISOString()
    };
    await setDoc(userRef, newUser);
    return newUser;
  }

  const data = snap.data() || {};
  const bal = Number.isFinite(Number(data.balance))
    ? roundPts(data.balance)
    : (Number.isFinite(Number(data.points)) ? roundPts(data.points) : 0);
  const exp = Number.isFinite(Number(data.exposure)) ? roundPts(data.exposure) : 0;

  if (data.balance === undefined || data.exposure === undefined || data.points === undefined) {
    await updateDoc(userRef, {
      balance: bal,
      points: bal,
      exposure: exp,
      pnl: Number.isFinite(Number(data.pnl)) ? Number(data.pnl) : 0
    });
  }

  return { ...data, username: data.username || cleanName, balance: bal, points: bal, exposure: exp };
}

// ==========================================
// 0. UNIVERSAL WALLET SYNC API (ALL USERS: ID 1 .. 1000+)
// ==========================================
app.get('/api/wallet/:username', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  try {
    const username = String(req.params.username || 'Client').trim() || 'Client';
    const userDoc = await ensureUserWalletDoc(username, 'Client');
    const wallet = {
      username,
      balance: roundPts(userDoc?.balance ?? userDoc?.points ?? 0),
      exposure: roundPts(userDoc?.exposure ?? 0)
    };
    return res.json({
      success: true,
      availableMargin: roundPts(wallet.balance - wallet.exposure),
      wallet
    });
  } catch (err) {
    console.error('GET /api/wallet error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

app.post('/api/wallet/sync', async (req, res) => {
  try {
    const username = String(req.body?.username || 'Client').trim() || 'Client';
    const existing = await ensureUserWalletDoc(username, 'Client');
    const currentBal = roundPts(existing?.balance ?? existing?.points ?? 0);
    const currentExp = roundPts(existing?.exposure ?? 0);
    const force = Boolean(req.body?.force);

    let nextBalance = currentBal;
    if (req.body?.balance !== undefined && req.body?.balance !== null) {
      const incomingBal = roundPts(req.body.balance);
      if (force || incomingBal > 0 || currentBal === 0) {
        nextBalance = incomingBal;
      }
    }

    const nextExposure = (req.body?.exposure !== undefined && req.body?.exposure !== null)
      ? roundPts(req.body.exposure)
      : currentExp;

    await updateDoc(doc(db, 'users', username), {
      balance: nextBalance,
      points: nextBalance,
      exposure: nextExposure,
      updatedAt: new Date().toISOString()
    });

    return res.json({
      success: true,
      availableMargin: roundPts(nextBalance - nextExposure),
      wallet: { username, balance: nextBalance, exposure: nextExposure }
    });
  } catch (err) {
    console.error('POST /api/wallet/sync error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

app.post('/api/wallet/bet', async (req, res) => {
  try {
    const username = String(req.body?.username || 'Client').trim() || 'Client';
    const amount = roundPts(req.body?.amount);
    if (amount <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid bet amount' });
    }

    const existing = await ensureUserWalletDoc(username, 'Client');
    const currentBal = roundPts(existing?.balance ?? existing?.points ?? 0);
    const currentExp = roundPts(existing?.exposure ?? 0);
    const availableMargin = roundPts(currentBal - currentExp);

    if (availableMargin < amount) {
      return res.status(400).json({
        success: false,
        code: 'EXPOSURE_LIMIT_REACHED',
        message: 'Insufficient balance / exposure limit reached',
        availableMargin,
        wallet: { username, balance: currentBal, exposure: currentExp }
      });
    }

    const nextExposure = roundPts(currentExp + amount);

    await updateDoc(doc(db, 'users', username), {
      balance: currentBal,
      points: currentBal,
      exposure: nextExposure,
      updatedAt: new Date().toISOString()
    });

    return res.json({
      success: true,
      availableMargin: roundPts(currentBal - nextExposure),
      wallet: { username, balance: currentBal, exposure: nextExposure }
    });
  } catch (err) {
    console.error('POST /api/wallet/bet error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

app.post('/api/wallet/settle', async (req, res) => {
  try {
    const username = String(req.body?.username || 'Client').trim() || 'Client';
    const game = String(req.body?.game || 'GAME').trim() || 'GAME';
    const roundId = String(req.body?.roundId || '').trim();
    const payout = roundPts(req.body?.payout || 0);
    const lossAmount = roundPts(req.body?.lossAmount || 0);
    const stakeReleased = roundPts(req.body?.stakeReleased || 0);
    const releaseAll = Boolean(req.body?.releaseAll || req.body?.clearExposure);

    const existing = await ensureUserWalletDoc(username, 'Client');
    const currentBal = roundPts(existing?.balance ?? existing?.points ?? 0);
    const currentExp = roundPts(existing?.exposure ?? 0);

    const settleKey = roundId ? `${username}_${game}_${roundId}` : '';
    const settleRef = settleKey ? doc(db, 'wallet_settlements', settleKey) : null;

    if (settleRef) {
      const settleSnap = await getDoc(settleRef);
      if (settleSnap.exists()) {
        const nextExpAfterDup = releaseAll ? 0 : currentExp;
        if (nextExpAfterDup !== currentExp) {
          await updateDoc(doc(db, 'users', username), {
            exposure: nextExpAfterDup,
            updatedAt: new Date().toISOString()
          });
        }
        return res.json({
          success: true,
          alreadySettled: true,
          availableMargin: roundPts(currentBal - nextExpAfterDup),
          wallet: { username, balance: currentBal, exposure: nextExpAfterDup }
        });
      }
    }

    const effectiveRelease = releaseAll
      ? currentExp
      : (stakeReleased > 0 ? Math.min(currentExp, stakeReleased) : Math.min(currentExp, lossAmount || payout));

    const nextExposure = roundPts(currentExp - effectiveRelease);

    let nextBalance = currentBal;
    if (payout > 0) {
      nextBalance = roundPts(currentBal + payout);
    } else if (lossAmount > 0) {
      nextBalance = roundPts(currentBal - lossAmount);
    }

    await updateDoc(doc(db, 'users', username), {
      balance: nextBalance,
      points: nextBalance,
      exposure: nextExposure,
      updatedAt: new Date().toISOString()
    });

    if (settleRef) {
      await setDoc(settleRef, {
        username,
        game,
        roundId,
        payout,
        lossAmount,
        settledAt: new Date().toISOString()
      });
    }

    return res.json({
      success: true,
      availableMargin: roundPts(nextBalance - nextExposure),
      wallet: { username, balance: nextBalance, exposure: nextExposure }
    });
  } catch (err) {
    console.error('POST /api/wallet/settle error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ==========================================
// 1. ADMIN SWITCH TO CLIENT ROUTE (Smart Role & Domain Redirect)
// ==========================================
app.get('/switch-to-client', async (req, res) => {
  const targetUser = (req.query.user || 'Client').trim();
  const accountType = (req.query.type || 'Client').toLowerCase();

  try {
    await ensureUserWalletDoc(targetUser, accountType.includes('master') ? 'Master' : 'Client');
  } catch (err) {
    console.error('Switch ensure user error:', err);
  }

  if (accountType.includes('master') || accountType.includes('super') || accountType.includes('admin')) {
    return res.redirect(`/admin-dashboard?user=${encodeURIComponent(targetUser)}`);
  }

  const masterAdminKey = 'soni_super_admin_secret_key_2026';
  res.redirect(`https://soniexchange-client.onrender.com/dashboard?user=${encodeURIComponent(targetUser)}&admin_token=${masterAdminKey}`);
});

// ==========================================
// 2. CLIENT PORTAL DASHBOARD (Game/Betting UI for clients)
// ==========================================
app.get('/client-portal-dashboard', async (req, res) => {
  const username = (req.query.user || 'Client').trim();
  let wallet = { balance: 0, exposure: 0 };

  try {
    const userDoc = await ensureUserWalletDoc(username, 'Client');
    if (userDoc) {
      wallet = {
        balance: Number(userDoc.balance || 0),
        exposure: Number(userDoc.exposure || 0)
      };
    }
  } catch (err) {
    console.error('Portal wallet load error:', err);
  }

  res.send(`
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8">
      <title>Client Dashboard - Soniexchange</title>
      <script src="https://cdn.tailwindcss.com"></script>
      <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css">
    </head>
    <body class="bg-gray-900 text-white min-h-screen p-6">
      <div class="max-w-4xl mx-auto bg-gray-800 p-6 rounded-lg shadow-lg border border-gray-700">
        <div class="flex justify-between items-center border-b border-gray-700 pb-4 mb-4">
          <h1 class="text-xl font-bold text-green-400">SONIEXCHANGE - Client Dashboard</h1>
          <div class="flex items-center space-x-3 text-xs">
            <span class="bg-gray-900 px-3 py-1.5 rounded border border-gray-700">Balance: <strong class="text-green-400">${wallet.balance.toLocaleString()}</strong></span>
            <span class="bg-gray-900 px-3 py-1.5 rounded border border-gray-700">Exp: <strong class="text-red-400">${wallet.exposure.toLocaleString()}</strong></span>
            <span class="bg-blue-600 px-3 py-1 rounded text-sm font-semibold">User: ${username}</span>
          </div>
        </div>
        <div class="space-y-4">
          <p class="text-gray-300">Aap successfully admin panel se is client ID par switch ho chuke hain.</p>
          <div class="bg-gray-900 p-4 rounded border border-gray-700">
            <h2 class="font-bold text-yellow-400 mb-2">Live Matches & Odds</h2>
            <p class="text-xs text-gray-400">Yahan aapka live cricket aur betting interface load hoga.</p>
          </div>
          <a href="javascript:window.close();" class="inline-block bg-red-600 hover:bg-red-700 text-white px-4 py-2 rounded text-sm font-bold">Close Window / Go Back</a>
        </div>
      </div>
    </body>
    </html>
  `);
});

// Mount Modular Routes
app.use('/', setupAuthRoutes(db, getBotInstance));
app.use('/', setupAdminRoutes(db));
app.use('/', setupApiRoutes(db));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Soniexchange modular server running smoothly on port ${PORT}`));
