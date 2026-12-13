const express = require('express');
const router = express.Router();
const axios = require('axios');
const { doc, getDoc, setDoc, collection, getDocs, query, where, runTransaction, serverTimestamp } = require('firebase/firestore');
const { getHeaderAndSidebar, getModalsHTML, getModalScriptsJS } = require('../frontend/uiComponents');

function toNum(v, fallback = 0) {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
}

function formatWalletDoc(id, d = {}) {
    const balance = toNum(d.balance ?? d.points, 0);
    const exposure = toNum(d.exposure, 0);
    const pnl = toNum(d.pnl, 0);
    return {
        username: d.username || id,
        role: d.role || d.accountType || 'Client',
        balance,
        points: balance,
        exposure,
        availableBalance: Math.max(0, balance - exposure),
        pnl,
        creditRef: toNum(d.creditRef, 0),
        exposureLimit: toNum(d.exposureLimit, 0),
        userActive: d.userActive !== false,
        betActive: d.betActive !== false,
        createdBy: d.createdBy || 'Soniexchange'
    };
}

async function resolveUserDoc(db, rawUsername, { createIfMissing = false } = {}) {
    const cleanName = String(rawUsername || '').trim();
    if (!cleanName) return null;

    // 1. Exact document ID match
    const exactRef = doc(db, 'users', cleanName);
    const exactSnap = await getDoc(exactRef);
    if (exactSnap.exists()) {
        return { ref: exactRef, id: exactSnap.id, data: exactSnap.data() || {} };
    }

    // 2. Case-insensitive match across users collection (id or username field)
    const lowerTarget = cleanName.toLowerCase();
    const allSnap = await getDocs(collection(db, 'users'));
    for (const docItem of allSnap.docs) {
        const d = docItem.data() || {};
        const docIdLower = String(docItem.id || '').trim().toLowerCase();
        const fieldNameLower = String(d.username || '').trim().toLowerCase();
        if (docIdLower === lowerTarget || fieldNameLower === lowerTarget) {
            return { ref: docItem.ref, id: docItem.id, data: d };
        }
    }

    // 3. Optional auto-create so wallet calls don't fail with "User not found"
    if (createIfMissing) {
        const freshUser = {
            username: cleanName,
            role: 'Client',
            balance: 0,
            points: 0,
            exposure: 0,
            pnl: 0,
            creditRef: 0,
            exposureLimit: 0,
            userActive: true,
            betActive: true,
            createdBy: 'Soniexchange',
            createdAt: new Date().toISOString()
        };
        await setDoc(exactRef, freshUser);
        return { ref: exactRef, id: cleanName, data: freshUser };
    }

    return null;
}

function setupApiRoutes(db) {
    // SEARCH USERS API (REALTIME)
    router.get('/api/search-users', async (req, res) => {
        const q = (req.query.q || '').trim().toLowerCase();
        const loggedInUser = req.query.loggedInUser || 'Soniexchange';

        if (!q) return res.json([]);

        try {
            let usersList = [];
            if (loggedInUser === 'Soniexchange') {
                const querySnapshot = await getDocs(collection(db, "users"));
                querySnapshot.forEach((docItem) => {
                    if (docItem.id !== 'Soniexchange') {
                        usersList.push(formatWalletDoc(docItem.id, docItem.data()));
                    }
                });
            } else {
                const queryRef = query(collection(db, "users"), where("createdBy", "==", loggedInUser));
                const querySnapshot = await getDocs(queryRef);
                querySnapshot.forEach((docItem) => {
                    usersList.push(formatWalletDoc(docItem.id, docItem.data()));
                });
            }

            const filtered = usersList.filter(u => u.username.toLowerCase().includes(q));
            res.json(filtered);
        } catch (err) {
            console.error(err);
            res.json([]);
        }
    });

    // GET USER DETAIL FOR MARKET ANALYSIS MODAL
    router.get('/api/user-detail', async (req, res) => {
        const username = (req.query.username || '').trim();
        if (!username) return res.json({ success: false });

        try {
            const resolved = await resolveUserDoc(db, username, { createIfMissing: false });
            if (resolved) {
                return res.json({ success: true, user: formatWalletDoc(resolved.id, resolved.data) });
            }
            res.json({ success: false });
        } catch (err) {
            console.error(err);
            res.json({ success: false });
        }
    });

    // LIVE WALLET STATE FOR ANY CLIENT / GAME / ADMIN
    router.get('/api/wallet/:username', async (req, res) => {
        const username = (req.params.username || '').trim();
        if (!username) return res.status(400).json({ success: false, error: 'username required' });

        try {
            const resolved = await resolveUserDoc(db, username, { createIfMissing: true });
            if (!resolved) {
                return res.status(404).json({ success: false, error: 'User not found' });
            }
            return res.json({ success: true, wallet: formatWalletDoc(resolved.id, resolved.data) });
        } catch (err) {
            console.error('Get wallet error:', err);
            res.status(500).json({ success: false, error: err.message });
        }
    });

    // PLACE BET IN ANY GAME / MATCH -> LOCK BALANCE & ADD EXPOSURE (+)
    router.post('/api/wallet/bet', async (req, res) => {
        const { username, amount, game, matchId } = req.body || {};
        const stake = toNum(amount, 0);
        const cleanUser = String(username || '').trim();

        if (!cleanUser || stake <= 0) {
            return res.status(400).json({ success: false, error: 'Valid username and stake amount required' });
        }

        try {
            const resolved = await resolveUserDoc(db, cleanUser, { createIfMissing: false });
            if (!resolved) {
                return res.status(404).json({ success: false, error: 'User not found' });
            }

            const wallet = await runTransaction(db, async (tx) => {
                const snap = await tx.get(resolved.ref);
                if (!snap.exists()) {
                    throw new Error('User not found');
                }
                const d = snap.data() || {};
                if (d.userActive === false || d.betActive === false) {
                    throw new Error('User or betting is inactive');
                }

                const curBalance = toNum(d.balance ?? d.points, 0);
                const curExposure = toNum(d.exposure, 0);
                const exposureLimit = toNum(d.exposureLimit, 0);

                if (curBalance < stake) {
                    throw new Error('Insufficient balance');
                }
                if (exposureLimit > 0 && curExposure + stake > exposureLimit) {
                    throw new Error('Exposure limit exceeded');
                }

                const nextBalance = curBalance - stake;
                const nextExposure = curExposure + stake;

                tx.update(resolved.ref, {
                    balance: nextBalance,
                    points: nextBalance,
                    exposure: nextExposure,
                    lastGame: game || d.lastGame || 'exchange',
                    lastMatchId: matchId || d.lastMatchId || null,
                    updatedAt: serverTimestamp()
                });

                return formatWalletDoc(snap.id, {
                    ...d,
                    balance: nextBalance,
                    points: nextBalance,
                    exposure: nextExposure
                });
            });

            res.json({ success: true, wallet });
        } catch (err) {
            console.error('Bet exposure error:', err);
            res.status(400).json({ success: false, error: err.message });
        }
    });

    // SETTLE GAME / MATCH -> RELEASE EXPOSURE & APPLY WIN (+) OR LOSS (-)
    router.post('/api/wallet/settle', async (req, res) => {
        const { username, stakeAmount, payoutAmount, game, matchId } = req.body || {};
        const stake = Math.max(0, toNum(stakeAmount, 0));
        const payout = Math.max(0, toNum(payoutAmount, 0));
        const cleanUser = String(username || '').trim();

        if (!cleanUser) {
            return res.status(400).json({ success: false, error: 'username required' });
        }

        try {
            const resolved = await resolveUserDoc(db, cleanUser, { createIfMissing: false });
            if (!resolved) {
                return res.status(404).json({ success: false, error: 'User not found' });
            }

            const result = await runTransaction(db, async (tx) => {
                const snap = await tx.get(resolved.ref);
                if (!snap.exists()) {
                    throw new Error('User not found');
                }
                const d = snap.data() || {};
                const curBalance = toNum(d.balance ?? d.points, 0);
                const curExposure = toNum(d.exposure, 0);
                const curPnl = toNum(d.pnl, 0);

                const nextExposure = Math.max(0, curExposure - stake);
                const nextBalance = curBalance + payout;
                const netDelta = payout - stake;
                const nextPnl = curPnl + netDelta;

                tx.update(resolved.ref, {
                    balance: nextBalance,
                    points: nextBalance,
                    exposure: nextExposure,
                    pnl: nextPnl,
                    lastGame: game || d.lastGame || 'exchange',
                    lastMatchId: matchId || d.lastMatchId || null,
                    updatedAt: serverTimestamp()
                });

                return {
                    netDelta,
                    wallet: formatWalletDoc(snap.id, {
                        ...d,
                        balance: nextBalance,
                        points: nextBalance,
                        exposure: nextExposure,
                        pnl: nextPnl
                    })
                };
            });

            res.json({ success: true, netDelta: result.netDelta, wallet: result.wallet });
        } catch (err) {
            console.error('Settle error:', err);
            res.status(400).json({ success: false, error: err.message });
        }
    });

    // LIVE MARKET TRIAL API ROUTE
    router.get('/live-market', async (req, res) => {
        const loggedInUser = req.query.username || 'Soniexchange';
        try {
            const userRef = doc(db, 'users', loggedInUser);
            const docSnap = await getDoc(userRef);
            const currentUser = docSnap.exists() ? docSnap.data() : { role: 'ADMIN' };

            let apiData = [];
            try {
                const response = await axios.get('http://103.189.172.254:8887/get-series-redis', { timeout: 5000 });
                apiData = response.data;
            } catch (apiErr) {
                console.error("Trial API fetch error:", apiErr.message);
            }

            let contentHTML = '';
            if (Array.isArray(apiData) && apiData.length > 0) {
                contentHTML = apiData.map(item => `
                    <div class="bg-white p-3 rounded shadow-xs border border-gray-200 flex justify-between items-center text-xs">
                        <div>
                            <span class="font-bold text-[#0077b6]">Sport:</span> ${item.sportName || 'N/A'} (ID: ${item.sportId || '-'})<br>
                            <span class="font-semibold text-gray-700">Competition:</span> ${item.competitionName || 'N/A'} (ID: ${item.competitionId || '-'})
                        </div>
                        <div class="text-right">
                            <span class="bg-gray-100 px-2 py-1 rounded text-[10px] font-bold">Region: ${item.competitionRegion || 'GLOBAL'}</span><br>
                            <span class="text-gray-500 text-[10px]">Market Count: ${item.marketCount || 0}</span>
                        </div>
                    </div>
                `).join('');
            } else {
                contentHTML = `<div class="p-4 bg-white text-center text-gray-500 rounded border">No live market data available right now from trial API or API is offline.</div>`;
            }

            res.send(`
                <!DOCTYPE html>
                <html lang="en">
                <head>
                    <meta charset="UTF-8">
                    <meta name="viewport" content="width=device-width, initial-scale=1.0">
                    <title>Live Market - Soniexchange</title>
                    <script src="https://cdn.tailwindcss.com"></script>
                    <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css">
                    <style>body { font-family: Arial, sans-serif; background-color: #f4f6f8; margin: 0; }</style>
                </head>
                <body class="min-h-screen flex flex-col text-xs">
                    ${getHeaderAndSidebar(loggedInUser, currentUser.role)}
                    <main class="flex-1 p-4 max-w-6xl mx-auto w-full space-y-3">
                        <div class="flex justify-between items-center mb-2">
                            <h2 class="text-base font-bold text-gray-800"><i class="fa-solid fa-satellite-dish text-[#0077b6] mr-1"></i> Live Market Trial Feed</h2>
                            <a href="/live-market?username=${encodeURIComponent(loggedInUser)}" class="bg-[#0077b6] text-white px-3 py-1 rounded text-xs font-bold shadow-xs">Refresh Feed</a>
                        </div>
                        <div class="space-y-2">
                            ${contentHTML}
                        </div>
                    </main>
                    ${getModalsHTML(loggedInUser)}
                    ${getModalScriptsJS()}
                </body>
                </html>
            `);
        } catch (err) {
            console.error(err);
            res.redirect('/');
        }
    });

    return router;
}

module.exports = setupApiRoutes;
