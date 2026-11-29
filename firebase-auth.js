import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js";
import {
  getAuth, onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  GoogleAuthProvider, FacebookAuthProvider, signInWithPopup, signOut, sendPasswordResetEmail,
  RecaptchaVerifier, signInWithPhoneNumber, updateProfile
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js";
import {
  getFirestore, doc, setDoc, getDoc, collection, addDoc, serverTimestamp
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js";

const configured = firebaseConfig.apiKey && !firebaseConfig.apiKey.startsWith("PASTE_")
  && firebaseConfig.projectId && !firebaseConfig.projectId.startsWith("PASTE_")
  && firebaseConfig.appId && !firebaseConfig.appId.startsWith("PASTE_");

let auth, db, confirmation, recaptcha;
const $ = (id) => document.getElementById(id);
const status = (message, error = false) => {
  const el = $("authStatus");
  if (el) { el.textContent = message; el.style.color = error ? "#ff9b9b" : "#a9f2d2"; }
};
const ensureConfigured = () => {
  if (!configured || !auth || !db) throw new Error("Firebase ще не підключено. Потрібно вставити конфігурацію проєкту у firebase-config.js.");
};
const userProfile = async (user) => {
  if (!user || !db) return;
  await setDoc(doc(db, "users", user.uid), {
    uid: user.uid, email: user.email || null, phoneNumber: user.phoneNumber || null,
    displayName: user.displayName || null, photoURL: user.photoURL || null,
    lastLoginAt: serverTimestamp()
  }, { merge: true });
};
const report = (err) => {
  const messages = {
    "auth/operation-not-allowed": "Цей спосіб входу ще не ввімкнений у Firebase Authentication.",
    "auth/popup-blocked": "Браузер заблокував спливаюче вікно. Дозволь спливаючі вікна й повтори.",
    "auth/unauthorized-domain": "Домен сайту не доданий до Firebase Authorized domains.",
    "auth/invalid-credential": "Неправильна пошта або пароль.",
    "auth/email-already-in-use": "Ця електронна адреса вже зареєстрована.",
    "auth/weak-password": "Пароль має містити щонайменше 6 символів.",
    "auth/invalid-phone-number": "Перевір формат номера з кодом країни, наприклад +380...",
    "auth/too-many-requests": "Забагато спроб. Спробуй пізніше."
  };
  status(messages[err.code] || err.message || "Не вдалося виконати дію.", true);
};
if (configured) {
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app);
  onAuthStateChanged(auth, async (user) => {
    try { if (user) await userProfile(user); } catch (e) { console.error("ANIMORA profile sync:", e); }
    const label = $("accountState");
    if (label) label.textContent = user ? (user.displayName || user.email || user.phoneNumber || "Ви увійшли") : "Гість";
    const signOutButton = $("signOutButton");
    if (signOutButton) signOutButton.hidden = !user;
  });
} else {
  console.info("ANIMORA: Firebase config is not set yet.");
  const label = $("accountState");
  if (label) label.textContent = "Авторизацію ще не підключено";
}

async function emailRegister(email, password, displayName) {
  ensureConfigured();
  const result = await createUserWithEmailAndPassword(auth, email.trim(), password);
  if (displayName) await updateProfile(result.user, { displayName: displayName.trim() });
  await userProfile(result.user);
  status("Акаунт створено. Вітаємо в ANIMORA!");
}
async function emailLogin(email, password) {
  ensureConfigured();
  const result = await signInWithEmailAndPassword(auth, email.trim(), password);
  await userProfile(result.user);
  status("Вхід виконано.");
}
async function providerLogin(kind) {
  ensureConfigured();
  const provider = kind === "facebook" ? new FacebookAuthProvider() : new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const result = await signInWithPopup(auth, provider);
  await userProfile(result.user);
  status("Вхід виконано.");
}
async function resetPassword(email) {
  ensureConfigured();
  if (!email.trim()) throw new Error("Спочатку введи електронну пошту.");
  await sendPasswordResetEmail(auth, email.trim());
  status("Посилання для відновлення пароля надіслано на пошту.");
}
async function startPhoneLogin(phone) {
  ensureConfigured();
  if (!recaptcha) recaptcha = new RecaptchaVerifier(auth, "recaptcha-container", { size: "normal" });
  confirmation = await signInWithPhoneNumber(auth, phone.trim(), recaptcha);
  $("smsCodeArea")?.classList.remove("hidden");
  status("SMS-код надіслано. Введи його нижче.");
}
async function verifyPhoneCode(code) {
  ensureConfigured();
  if (!confirmation) throw new Error("Спочатку запроси SMS-код.");
  const result = await confirmation.confirm(code.trim());
  await userProfile(result.user);
  status("Номер підтверджено. Вхід виконано.");
}
async function saveProject(project) {
  ensureConfigured();
  const user = auth.currentUser;
  if (!user) throw new Error("Увійди в акаунт, щоб зберегти проєкт у хмарі.");
  const ref = await addDoc(collection(db, "users", user.uid, "projects"), {
    ...project, updatedAt: serverTimestamp()
  });
  status("Проєкт синхронізовано з твоїм акаунтом.");
  return ref.id;
}
async function loadProjects() {
  ensureConfigured();
  const user = auth.currentUser;
  if (!user) throw new Error("Спочатку увійди в акаунт.");
  const { getDocs, query, orderBy } = await import("https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js");
  const snap = await getDocs(query(collection(db, "users", user.uid, "projects"), orderBy("updatedAt", "desc")));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

const run = async (fn) => { try { await fn(); } catch (e) { report(e); } };
$("openAccount")?.addEventListener("click", () => $("accountPanel")?.classList.toggle("hidden"));
$("registerButton")?.addEventListener("click", () => run(() => emailRegister($("authEmail").value, $("authPassword").value, $("authName").value)));
$("loginButton")?.addEventListener("click", () => run(() => emailLogin($("authEmail").value, $("authPassword").value)));
$("googleButton")?.addEventListener("click", () => run(() => providerLogin("google")));
$("facebookButton")?.addEventListener("click", () => run(() => providerLogin("facebook")));
$("resetPasswordButton")?.addEventListener("click", () => run(() => resetPassword($("authEmail").value)));
$("sendSmsButton")?.addEventListener("click", () => run(() => startPhoneLogin($("authPhone").value)));
$("verifySmsButton")?.addEventListener("click", () => run(() => verifyPhoneCode($("smsCode").value)));
$("signOutButton")?.addEventListener("click", () => run(async () => { ensureConfigured(); await signOut(auth); status("Ви вийшли з акаунта."); }));
$("saveCloudButton")?.addEventListener("click", () => run(async () => {
  const project = JSON.parse(localStorage.getItem("animora_last_project") || "null");
  if (!project) throw new Error("Спочатку створи проєкт.");
  await saveProject(project);
}));
$("listCloudButton")?.addEventListener("click", () => run(async () => {
  const projects = await loadProjects();
  status("У хмарі знайдено проєктів: " + projects.length);
  const out = $("cloudProjects");
  if (out) out.textContent = projects.map(p => p.name || "Без назви").join("\n") || "Поки що проєктів немає.";
}));
