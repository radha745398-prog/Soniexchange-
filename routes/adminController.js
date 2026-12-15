const { doc, getDoc, setDoc, updateDoc } = require('firebase/firestore');

function num(v, fallback = 0) {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
}

function getBalance(userDoc = {}) {
    return num(userDoc.balance ?? userDoc.points, 0);
}

function normalizeTxnPass(val) {
    return String(val ?? '').trim();
}

function isSuperAdminActor(actorKey, actorData = {}) {
    const cleanKey = String(actorKey || '').trim().toLowerCase();
    const role = String(actorData.role || '').trim().toLowerCase();
    return cleanKey === 'soniexchange' || role === 'admin' || role === 'superadmin';
}

async function verifyActorPermission(db, actorKey, enteredTxnPass) {
    const cleanActor = String(actorKey || '').trim();
    if (!cleanActor) {
        return { ok: false, redirectTo: '/' };
    }

    const actorRef = doc(db, 'users', cleanActor);
    const actorSnap = await getDoc(actorRef);
    if (!actorSnap.exists()) {
        return { ok: false, redirectTo: '/' };
    }

    const actorData = actorSnap.data() || {};

    // Admin ke liye koi rok-tok nahi
    if (isSuperAdminActor(cleanActor, actorData)) {
        return { ok: true, actorData, actorRef, isAdmin: true };
    }

    // Super / Master ke liye apna exact 6-digit txnPassword zaroori hai
    const expectedTxnPass = normalizeTxnPass(actorData.txnPassword);
    const providedTxnPass = normalizeTxnPass(enteredTxnPass);

    if (!expectedTxnPass || !providedTxnPass || providedTxnPass !== expectedTxnPass) {
        return {
            ok: false,
            redirectTo: `/soni-view?username=${encodeURIComponent(cleanActor)}&error=invalid_txn_password`
        };
    }

    return { ok: true, actorData, actorRef, isAdmin: false };
}

// Admin / Master / Super se Client/User ko balance dena (Deposit)
async function handleDeposit(req, res, db) {
    const { loggedInUser, clientUsername, amount, txnPassword } = req.body;
    const depositAmount = Number(amount);
    const senderKey = (loggedInUser || req.session?.loggedInUser || 'Soniexchange').trim();

    if (isNaN(depositAmount) || depositAmount <= 0 || !clientUsername) {
        return res.redirect(`/soni-view?username=${encodeURIComponent(senderKey)}`);
    }

    try {
        const authCheck = await verifyActorPermission(db, senderKey, txnPassword);
        if (!authCheck.ok) {
            return res.redirect(authCheck.redirectTo);
        }

        const senderData = authCheck.actorData;
        const senderRef = authCheck.actorRef;

        const receiverRef = doc(db, 'users', clientUsername.trim());
        const receiverSnap = await getDoc(receiverRef);
        if (!receiverSnap.exists()) {
            return res.redirect(`/soni-view?username=${encodeURIComponent(senderKey)}`);
        }
        const receiverData = receiverSnap.data();

        const senderBal = getBalance(senderData);
        const receiverBal = getBalance(receiverData);

        if (senderBal < depositAmount) {
            return res.redirect(`/soni-view?username=${encodeURIComponent(senderKey)}`);
        }

        const nextSenderBal = senderBal - depositAmount;
        const nextReceiverBal = receiverBal + depositAmount;

        await updateDoc(receiverRef, {
            balance: nextReceiverBal,
            points: nextReceiverBal,
            exposure: num(receiverData.exposure, 0),
            pnl: num(receiverData.pnl, 0)
        });

        await updateDoc(senderRef, {
            balance: nextSenderBal,
            points: nextSenderBal
        });

        res.redirect(`/soni-view?username=${encodeURIComponent(senderKey)}`);
    } catch (err) {
        console.error("Deposit Error:", err);
        res.redirect(`/soni-view?username=${encodeURIComponent(senderKey)}`);
    }
}

// Client/User se balance wapas lena (Withdraw)
async function handleWithdraw(req, res, db) {
    const { loggedInUser, clientUsername, amount, txnPassword } = req.body;
    const withdrawAmount = Number(amount);
    const senderKey = (loggedInUser || req.session?.loggedInUser || 'Soniexchange').trim();

    if (isNaN(withdrawAmount) || withdrawAmount <= 0 || !clientUsername) {
        return res.redirect(`/soni-view?username=${encodeURIComponent(senderKey)}`);
    }

    try {
        const authCheck = await verifyActorPermission(db, senderKey, txnPassword);
        if (!authCheck.ok) {
            return res.redirect(authCheck.redirectTo);
        }

        const senderData = authCheck.actorData;
        const senderRef = authCheck.actorRef;

        const receiverRef = doc(db, 'users', clientUsername.trim());
        const receiverSnap = await getDoc(receiverRef);
        if (!receiverSnap.exists()) {
            return res.redirect(`/soni-view?username=${encodeURIComponent(senderKey)}`);
        }
        const receiverData = receiverSnap.data();

        const senderBal = getBalance(senderData);
        const receiverBal = getBalance(receiverData);

        const actualWithdraw = Math.min(receiverBal, withdrawAmount);
        const nextReceiverBal = receiverBal - actualWithdraw;
        const nextSenderBal = senderBal + actualWithdraw;

        await updateDoc(receiverRef, {
            balance: nextReceiverBal,
            points: nextReceiverBal
        });

        await updateDoc(senderRef, {
            balance: nextSenderBal,
            points: nextSenderBal
        });

        res.redirect(`/soni-view?username=${encodeURIComponent(senderKey)}`);
    } catch (err) {
        console.error("Withdraw Error:", err);
        res.redirect(`/soni-view?username=${encodeURIComponent(senderKey)}`);
    }
}

async function handleExposureLimit(req, res, db) {
    const { loggedInUser, clientUsername, newLimit, txnPassword } = req.body;
    const limitAmount = Number(newLimit);
    const adminKey = (loggedInUser || req.session?.loggedInUser || 'Soniexchange').trim();

    if (isNaN(limitAmount) || limitAmount < 0 || !clientUsername) {
        return res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
    }

    try {
        const authCheck = await verifyActorPermission(db, adminKey, txnPassword);
        if (!authCheck.ok) {
            return res.redirect(authCheck.redirectTo);
        }

        const clientRef = doc(db, 'users', clientUsername.trim());
        const clientSnap = await getDoc(clientRef);
        if (!clientSnap.exists()) {
            return res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
        }

        await updateDoc(clientRef, { exposureLimit: limitAmount });
        res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
    } catch (err) {
        console.error("Exposure Limit Error:", err);
        res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
    }
}

async function handleCreditRef(req, res, db) {
    const { loggedInUser, clientUsername, newCredit, txnPassword } = req.body;
    const creditAmount = Number(newCredit);
    const adminKey = (loggedInUser || req.session?.loggedInUser || 'Soniexchange').trim();

    if (isNaN(creditAmount) || creditAmount < 0 || !clientUsername) {
        return res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
    }

    try {
        const authCheck = await verifyActorPermission(db, adminKey, txnPassword);
        if (!authCheck.ok) {
            return res.redirect(authCheck.redirectTo);
        }

        const clientRef = doc(db, 'users', clientUsername.trim());
        const clientSnap = await getDoc(clientRef);
        if (!clientSnap.exists()) {
            return res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
        }

        await updateDoc(clientRef, { creditRef: creditAmount });
        res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
    } catch (err) {
        console.error("Credit Reference Error:", err);
        res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
    }
}

async function handlePasswordChange(req, res, db) {
    const { loggedInUser, clientUsername, newPassword, confirmPassword, txnPassword } = req.body;
    const adminKey = (loggedInUser || req.session?.loggedInUser || 'Soniexchange').trim();

    if (!clientUsername || !newPassword || newPassword !== confirmPassword) {
        return res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
    }

    try {
        const authCheck = await verifyActorPermission(db, adminKey, txnPassword);
        if (!authCheck.ok) {
            return res.redirect(authCheck.redirectTo);
        }

        const clientRef = doc(db, 'users', clientUsername.trim());
        const clientSnap = await getDoc(clientRef);
        if (!clientSnap.exists()) {
            return res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
        }

        await updateDoc(clientRef, { password: newPassword });
        res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
    } catch (err) {
        console.error("Password Change Error:", err);
        res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
    }
}

async function handleStatusChange(req, res, db) {
    const { loggedInUser, clientUsername, userActive, betActive, txnPassword } = req.body;
    const adminKey = (loggedInUser || req.session?.loggedInUser || 'Soniexchange').trim();

    if (!clientUsername) {
        return res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
    }

    try {
        const authCheck = await verifyActorPermission(db, adminKey, txnPassword);
        if (!authCheck.ok) {
            return res.redirect(authCheck.redirectTo);
        }

        const clientRef = doc(db, 'users', clientUsername.trim());
        const clientSnap = await getDoc(clientRef);
        if (!clientSnap.exists()) {
            return res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
        }

        await updateDoc(clientRef, {
            userActive: userActive === 'true',
            betActive: betActive === 'true'
        });

        res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
    } catch (err) {
        console.error("Change Status Error:", err);
        res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
    }
}

// Admin (`Soniexchange`) apna balance daalne / update karne ke liye
async function handleUpdateAdminBalance(req, res, db) {
    const { loggedInUser, newBalance, txnPassword } = req.body;
    const amount = Number(newBalance);
    const adminKey = (loggedInUser || req.session?.loggedInUser || 'Soniexchange').trim();

    if (isNaN(amount) || amount < 0 || adminKey !== 'Soniexchange') {
        return res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
    }

    try {
        const authCheck = await verifyActorPermission(db, 'Soniexchange', txnPassword);
        if (!authCheck.ok) {
            return res.redirect(authCheck.redirectTo);
        }

        const user = authCheck.actorData;
        const userRef = authCheck.actorRef;

        await updateDoc(userRef, {
            balance: amount,
            points: amount,
            creditRef: amount,
            exposure: num(user.exposure, 0),
            pnl: num(user.pnl, 0)
        });

        res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
    } catch (err) {
        console.error(err);
        res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
    }
}

// Naya Client / Master / Super banane ka logic:
// - Admin: bina rok-tok ke bana sakta hai
// - Super / Master: apna 6-digit txnPassword match karega tabhi banega, random number se nahi
async function handleCreateClient(req, res, db) {
    const { createdBy, clientName, password, creditRef, accountType, txnPassword } = req.body;
    const creatorKey = (createdBy || req.session?.loggedInUser || 'Soniexchange').trim();
    const cleanClientName = String(clientName || '').trim();
    const targetRole = String(accountType || 'Client').trim();

    if (!cleanClientName || !password) {
        return res.redirect('/soni-view?username=' + encodeURIComponent(creatorKey));
    }

    try {
        const authCheck = await verifyActorPermission(db, creatorKey, txnPassword);
        if (!authCheck.ok) {
            return res.redirect(authCheck.redirectTo);
        }

        const userRef = doc(db, 'users', cleanClientName);
        const docSnap = await getDoc(userRef);
        if (docSnap.exists()) {
            return res.redirect('/soni-view?username=' + encodeURIComponent(creatorKey));
        }

        const refAmount = num(creditRef, 0);
        const isClientRole = targetRole.toLowerCase() === 'client' || targetRole.toLowerCase() === 'user';

        await setDoc(userRef, {
            username: cleanClientName,
            password: password,
            creditRef: refAmount,
            balance: 0,
            points: 0,
            exposure: 0,
            pnl: 0,
            exposureLimit: refAmount,
            role: targetRole || 'Client',
            createdBy: creatorKey,
            userActive: true,
            betActive: true,
            defaultPct: 0,
            txnPassword: '',
            mustChangePassword: true,
            isPlayerUI: isClientRole,
            createdAt: new Date().toISOString()
        });

        res.redirect('/soni-view?username=' + encodeURIComponent(creatorKey));
    } catch (err) {
        console.error(err);
        res.redirect('/soni-view?username=' + encodeURIComponent(creatorKey));
    }
}

module.exports = {
    handleDeposit,
    handleWithdraw,
    handleExposureLimit,
    handleCreditRef,
    handlePasswordChange,
    handleStatusChange,
    handleUpdateAdminBalance,
    handleCreateClient
};
