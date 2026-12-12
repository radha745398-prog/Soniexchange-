const { doc, getDoc, setDoc, updateDoc } = require('firebase/firestore');

function num(v, fallback = 0) {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
}

function getBalance(userDoc = {}) {
    return num(userDoc.balance ?? userDoc.points, 0);
}

// Admin / Master / Super se Client/User ko balance dena (Deposit)
async function handleDeposit(req, res, db) {
    const { loggedInUser, clientUsername, amount, txnPassword } = req.body;
    const depositAmount = Number(amount);
    const senderKey = (loggedInUser || 'Soniexchange').trim();

    if (isNaN(depositAmount) || depositAmount <= 0 || !clientUsername) {
        return res.redirect(`/soni-view?username=${encodeURIComponent(senderKey)}`);
    }

    try {
        const senderRef = doc(db, 'users', senderKey);
        const senderSnap = await getDoc(senderRef);
        if (!senderSnap.exists()) return res.redirect('/');
        const senderData = senderSnap.data();

        if (senderData.txnPassword && senderData.txnPassword !== txnPassword) {
            return res.redirect(`/soni-view?username=${encodeURIComponent(senderKey)}`);
        }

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
    const senderKey = (loggedInUser || 'Soniexchange').trim();

    if (isNaN(withdrawAmount) || withdrawAmount <= 0 || !clientUsername) {
        return res.redirect(`/soni-view?username=${encodeURIComponent(senderKey)}`);
    }

    try {
        const senderRef = doc(db, 'users', senderKey);
        const senderSnap = await getDoc(senderRef);
        if (!senderSnap.exists()) return res.redirect('/');
        const senderData = senderSnap.data();

        if (senderData.txnPassword && senderData.txnPassword !== txnPassword) {
            return res.redirect(`/soni-view?username=${encodeURIComponent(senderKey)}`);
        }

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
    const adminKey = (loggedInUser || 'Soniexchange').trim();

    if (isNaN(limitAmount) || limitAmount < 0 || !clientUsername) {
        return res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
    }

    try {
        const adminRef = doc(db, 'users', adminKey);
        const adminSnap = await getDoc(adminRef);
        if (!adminSnap.exists()) return res.redirect('/');
        const adminData = adminSnap.data();

        if (adminData.txnPassword && adminData.txnPassword !== txnPassword) {
            return res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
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
    const adminKey = (loggedInUser || 'Soniexchange').trim();

    if (isNaN(creditAmount) || creditAmount < 0 || !clientUsername) {
        return res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
    }

    try {
        const adminRef = doc(db, 'users', adminKey);
        const adminSnap = await getDoc(adminRef);
        if (!adminSnap.exists()) return res.redirect('/');
        const adminData = adminSnap.data();

        if (adminData.txnPassword && adminData.txnPassword !== txnPassword) {
            return res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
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
    const adminKey = (loggedInUser || 'Soniexchange').trim();

    if (!clientUsername || !newPassword || newPassword !== confirmPassword) {
        return res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
    }

    try {
        const adminRef = doc(db, 'users', adminKey);
        const adminSnap = await getDoc(adminRef);
        if (!adminSnap.exists()) return res.redirect('/');
        const adminData = adminSnap.data();

        if (adminData.txnPassword && adminData.txnPassword !== txnPassword) {
            return res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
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
    const adminKey = (loggedInUser || 'Soniexchange').trim();

    if (!clientUsername) {
        return res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
    }

    try {
        const adminRef = doc(db, 'users', adminKey);
        const adminSnap = await getDoc(adminRef);
        if (!adminSnap.exists()) return res.redirect('/');
        const adminData = adminSnap.data();

        if (adminData.txnPassword && adminData.txnPassword !== txnPassword) {
            return res.redirect(`/soni-view?username=${encodeURIComponent(adminKey)}`);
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

    if (isNaN(amount) || amount < 0 || loggedInUser !== 'Soniexchange') {
        return res.redirect(`/soni-view?username=${encodeURIComponent(loggedInUser || 'Soniexchange')}`);
    }

    try {
        const userRef = doc(db, 'users', 'Soniexchange');
        const docSnap = await getDoc(userRef);
        if (!docSnap.exists()) return res.redirect('/');
        const user = docSnap.data();

        if (user.txnPassword && user.txnPassword !== txnPassword) {
            return res.redirect(`/soni-view?username=${encodeURIComponent(loggedInUser)}`);
        }

        await updateDoc(userRef, {
            balance: amount,
            points: amount,
            creditRef: amount,
            exposure: num(user.exposure, 0),
            pnl: num(user.pnl, 0)
        });

        res.redirect(`/soni-view?username=${encodeURIComponent(loggedInUser)}`);
    } catch (err) {
        console.error(err);
        res.redirect(`/soni-view?username=${encodeURIComponent(loggedInUser)}`);
    }
}

// Naya Client / Master / Super banane par starting balance `0` (phir Deposit se balance milega)
async function handleCreateClient(req, res, db) {
    const { createdBy, clientName, password, creditRef, accountType, txnPassword } = req.body;
    const creatorKey = (createdBy || 'Soniexchange').trim();

    if (!clientName || !password) {
        return res.redirect('/soni-view?username=' + encodeURIComponent(creatorKey));
    }

    try {
        const userRef = doc(db, 'users', clientName.trim());
        const docSnap = await getDoc(userRef);
        if (docSnap.exists()) {
            return res.redirect('/soni-view?username=' + encodeURIComponent(creatorKey));
        }

        const refAmount = num(creditRef, 0);

        await setDoc(userRef, {
            username: clientName.trim(),
            password: password,
            creditRef: refAmount,
            balance: 0,
            points: 0,
            exposure: 0,
            pnl: 0,
            exposureLimit: refAmount,
            role: accountType || 'Client',
            createdBy: creatorKey,
            userActive: true,
            betActive: true,
            defaultPct: 0,
            txnPassword: txnPassword || '',
            mustChangePassword: true,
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
