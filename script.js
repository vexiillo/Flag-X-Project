// ============================================================================
// 1. IMPORT DATA & FIREBASE
// ============================================================================
import {
    officialCountries,
    subdivisions,
    territories,
    unofficial,
    historicalFlags,
    worldOrganizations,
    continentFlags
} from './flagsData.js';
import { libraryNotes, countrySelectionNotes } from './libraryNotes.js';
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, signInWithPopup, GoogleAuthProvider, onAuthStateChanged, signOut, signInAnonymously, deleteUser, reauthenticateWithPopup } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, doc, setDoc, getDoc, addDoc, collection, query, orderBy, limit, getDocs, writeBatch, where, getCountFromServer, deleteDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getMessaging, getToken, onMessage } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging.js";
// ============================================================================
// 2. FIREBASE CONFIGURATION & INITIALIZATION
// ============================================================================
const firebaseConfig = {
  apiKey: "AIzaSyAlBxWNXoeMgAv4v_B6PP5Xu3KhBm5cWlg",
  authDomain: "flag-x-project.firebaseapp.com",
  projectId: "flag-x-project",
  storageBucket: "flag-x-project.firebasestorage.app",
  messagingSenderId: "757798247535",
  appId: "1:757798247535:web:0462758fe10800f88d419a",
  measurementId: "G-R63CHPZPNE"
};
let app, auth, db, googleProvider, messaging;
try {
    app = initializeApp(firebaseConfig);
    auth = getAuth(app);
    db = getFirestore(app);
    googleProvider = new GoogleAuthProvider();
    googleProvider.setCustomParameters({ prompt: 'select_account' });   // selalu tampilkan pemilih akun, supaya bisa masuk dengan akun lain setelah logout
    messaging = getMessaging(app);
} catch (e) {
    console.error("Firebase Init Error:", e);
}
// ============================================================================
// 3. GLOBAL STATE & VARIABLES
// ============================================================================
// Audio
const sfxCorrect = new Audio('./correct.mp3');
sfxCorrect.volume = 1.0;
// Flag Pools
// Item hanya boleh dijadikan SOAL (gambar ditampilkan) kalau field flag terisi.
const hasFlagImage = (item) => !!(item && item.flag && item.flag.trim() !== '');
const beginnerFlagPool = [...officialCountries, ...subdivisions, ...territories, ...unofficial].filter(hasFlagImage);
const masterFlagPool = [...officialCountries, ...subdivisions, ...territories, ...unofficial, ...historicalFlags, ...worldOrganizations].filter(hasFlagImage);
// Capital Guess: official countries + subdivisions (yang punya capital sendiri)
// Sengaja TIDAK difilter hasFlagImage di sini — pool ini juga sumber distractor teks ibu
// kota di generateCapitalQuestion(). Filter gambar diterapkan saat pemilihan soal saja.
const capitalGuessData = [...officialCountries, ...subdivisions].filter(f => f.capital);
// Sub-tipe "capital" di Combo: pool lebih luas. historicalFlags disiapkan untuk masa depan —
// otomatis aktif begitu field capital ditambahkan di historical.js nanti.
// (Sama seperti capitalGuessData: tidak difilter agar tetap kaya sebagai distractor.)
const comboCapitalPool = [...officialCountries, ...subdivisions, ...territories, ...historicalFlags, ...worldOrganizations, ...unofficial].filter(f => f.capital);
// Pool khusus Time Attack & Survival — wajib punya gambar karena langsung jadi soal
const generalFlagPool = [...officialCountries, ...subdivisions, ...territories, ...worldOrganizations, ...unofficial].filter(hasFlagImage);
// Game State
let currentQuiz = {
    mode: null, dataset: [], score: 0, questionNumber: 0, totalQuestions: 0, 
    correctAnswer: null, timerId: null, timeLeft: 0, lives: 1, lastMode: null, 
    lastSubMode: null, correctCount: 0, wrongCount: 0, timeoutCount: 0, 
    responseTimes: [], questionStartTime: null, missedFlags: []
};
let leaderboardCurrentTab = 'alltime';
let powerUp5050Used = false;
const POWERUP_5050_MAX_USES = 2;
let powerUp5050Remaining = POWERUP_5050_MAX_USES;
let leaderboardSortMode = 'xp';
const LB_INVITE_MIN_PLAYERS = 10; // teks ajakan hilang setelah pemain >= angka ini (ganti 4 = hilang saat rank 4 terisi)
let leaderboardAllData = [];
let isLeaderboardLoading = false;
let leaderboardBootHandled = false;
let lbCountdownInterval = null;
let activeLibCard = null;
let _rankFetchToken = 0;
const APP_LOADING_STEPS = ['fonts', 'auth', 'appInit'];
const appLoadingState = {};
// Loading bergaya game: persen naik bertahap (ngebut -> jeda -> ngebut -> tahan di 99%),
// tampil minimal LOADING_MIN_MS sebelum 100%, TAPI tetap menunggu proses asli
// (fonts / auth / appInit). Mau lebih cepat atau lambat? Ubah LOADING_MIN_MS saja.
const LOADING_MIN_MS = 5500;
const LOADING_WAYPOINTS = [ // [persen, titik waktu 0..1 dari LOADING_MIN_MS]
    [1, 0],
    [15, 0.10], [15, 0.14],   // start cepat, jeda sebentar
    [45, 0.36], [45, 0.41],   // naik, jeda
    [70, 0.60], [70, 0.66],   // naik, jeda
    [99, 0.90], [99, 0.95],   // tanjakan terakhir, tahan di 99%
    [100, 1]
];
// kalau proses asli lambat, angka menunggu di batas ini (menurut jumlah proses yang sudah selesai)
const LOADING_CAPS = [60, 85, 99, 100];
const loadingStartTime = performance.now();
const loadingRingEl = document.getElementById('app-loading-ring');
const loadingPercentEl = document.getElementById('app-loading-percent');
if (loadingRingEl) loadingRingEl.style.transition = 'none'; // ring ikut angka persis, tanpa lag
let loadingShownPct = -1;
let loadingFinished = false;
function loadingTimePct(elapsed) {
    const p = Math.min(1, elapsed / LOADING_MIN_MS);
    for (let i = 1; i < LOADING_WAYPOINTS.length; i++) {
        const [v0, t0] = LOADING_WAYPOINTS[i - 1];
        const [v1, t1] = LOADING_WAYPOINTS[i];
        if (p <= t1) {
            const k = t1 === t0 ? 1 : (p - t0) / (t1 - t0);
            return v0 + (v1 - v0) * (k * k * (3 - 2 * k)); // smoothstep: pelan-cepat-pelan
        }
    }
    return 100;
}
function loadingTick() {
    const doneCount = Object.keys(appLoadingState).length;
    const cap = LOADING_CAPS[Math.min(doneCount, LOADING_CAPS.length - 1)];
    const pct = Math.round(Math.min(cap, loadingTimePct(performance.now() - loadingStartTime)));
    if (pct !== loadingShownPct) {
        loadingShownPct = pct;
        if (loadingRingEl) loadingRingEl.style.strokeDashoffset = 301.6 - (301.6 * pct / 100);
        if (loadingPercentEl) loadingPercentEl.textContent = pct + '%';
    }
    if (pct >= 100) {
        loadingFinished = true;
        const screen = document.getElementById('app-loading-screen');
        if (screen) {
            setTimeout(() => {
                screen.style.opacity = '0';
                setTimeout(() => screen.remove(), 400);
            }, 250);
        }
        return;
    }
    requestAnimationFrame(loadingTick);
}
requestAnimationFrame(loadingTick);
function markAppLoadingStep(step) {
    if (appLoadingState[step]) return;
    appLoadingState[step] = true;
}
if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => markAppLoadingStep('fonts')).catch(() => markAppLoadingStep('fonts'));
} else {
    markAppLoadingStep('fonts');
}
// jaring pengaman: kalau ada proses yang macet, paksa selesai
setTimeout(() => APP_LOADING_STEPS.forEach(markAppLoadingStep), LOADING_MIN_MS + 2500);
let historyActiveFilter = 'all';
let historyActiveSort = 'newest';
const historyFilterOptions = [
    { value: 'all', labelKey: 'filterAll', icon: 'fa-border-all' },
    { value: 'bookmarks', label: 'Bookmarks', icon: 'fa-bookmark' },
    { value: 'daily', labelKey: 'mode_daily_title', icon: 'fa-calendar-check' },    
    { value: 'classic', label: 'Classic', icon: 'fa-globe' },
    { value: 'n2f', label: 'Name → Flag', icon: 'fa-table-cells-large' },
    { value: 'trueFalse', label: 'True / False', icon: 'fa-circle-check' },
    { value: 'blurReveal', label: 'Blur Reveal', icon: 'fa-eye' },
    { value: 'subdivision', label: 'Showdown', icon: 'fa-building-flag' },
    { value: 'oddOneOut', label: 'Odd One Out', icon: 'fa-puzzle-piece' },
    { value: 'continent', label: 'Continent', icon: 'fa-map' },
    { value: 'capitalGuess', label: 'Capital Guess', icon: 'fa-building-columns' },
    { value: 'yearGuess', label: 'Year Guess', icon: 'fa-calendar-days' },
    { value: 'timeAttack', label: 'Time Attack', icon: 'fa-stopwatch' },
    { value: 'survival', label: 'Survival', icon: 'fa-heart-pulse' },
    { value: 'combo', label: 'Combo', icon: 'fa-bomb' }
];
const historySortOptions = [
    { value: 'newest', labelKey: 'sortNewest', icon: 'fa-clock-rotate-left' },
    { value: 'highest', labelKey: 'sortHighest', icon: 'fa-arrow-up-wide-short' }
];
let originalUsername = '';
let settings = { language: 'en', skill: 'casual', difficulty: 4, typeNameMode: false, soundEnabled: true };
// DOM Elements
const totalscoreValueEl = document.getElementById('totalscore-value');
const settingsPanel = document.getElementById('settings-panel');
const endQuizModal = document.getElementById('end-quiz-modal');
const geminiModal = document.getElementById('gemini-modal');
const geminiContentEl = document.getElementById('gemini-content');
const infoBtn = document.getElementById('info-btn');
const disclaimerPanel = document.getElementById('disclaimer-panel');
const profileBtn = document.getElementById('profile-btn');
const profilePanel = document.getElementById('profile-panel');
const usernameInput = document.getElementById('username-input');
const usernameActions = document.getElementById('username-actions');
const saveUsernameBtn = document.getElementById('save-username-btn');
const cancelUsernameBtn = document.getElementById('cancel-username-btn');
// ============================================================================
// 4. TRANSLATIONS DICTIONARY
// ============================================================================
const translations = {
    en: {
        totalScoreLabel: "XP",
        homeSubtitle: "Test Your Knowledge of the World",
        homePlayQuiz: "Play Quiz",
        homeFlagLibrary: "Flag Library",
        quizModesTitle: "Quiz Modes",
        backToMenu: "Back to Menu",
        continentClashTitle: "Choose a Continent",
        backToQuizModes: "Back to Quiz Modes",
        backToBookmarks: "Back to Bookmarks",
        quizScore: "XP",
        quizStreakLabel: "Streak",
        quizLivesLabel: "Lives",
        timerSecLabel: "sec left",
        quizEnd: "End Quiz",
        resultsTitle: "Quiz Over!",
        resultsFinalScore: "XP Earned",
        resultsPlayAgain: "Play Again",
        libraryTitle: "Flag Library",
        continentLibraryTitle: "Choose a Continent",
        backToLibrary: "Back to Library",
        backButton: "Back",
        endQuizModalTitle: "End Quiz?",
        endQuizModalText: "Are you sure you want to end this quiz? Your XP will be saved.",
        endQuizModalYes: "Yes, End",
        endQuizModalCancel: "Cancel",
        footer: "Flag-X © 2025. All Rights Reserved.",
        settingsSectionLabel: "Settings",
        settingsLanguage: "Language",
        settingsDifficulty: "Difficulty",
        difficultyEasy: "Easy",
        difficultyNormal: "Normal",
        difficultyHard: "Hard",
        settingsContact: "Contact",
        quizPromptFlag: "Which flag is this?",
        quizPromptGuessCapital: "What is the capital of {countryName}?",
        quizPromptYear: "Which year is this flag from?",
        resultsMessage: "You earned {score} XP!",
        timeAttackResultMessage: "You answered {questions} questions and earned {score} XP!",
        survivalResultMessage: "You survived {questions} questions and earned {score} XP!",
        comboResultMessage: "You survived the Combo Challenge for {questions} questions and earned {score} XP!",
        viewDetailBtn: "View Details",
        funFact: "Fun Fact",
        closeBtn: "Close",
        geminiError: "Sorry, we've reached our daily limit. Please try again tomorrow!",
        searchPlaceholder: "Search for a flag...",
        searchCountryPlaceholder: "Search for a country...",
        mode_classic_title: "Classic Mode",
        mode_classic_desc: "Guess 20 official country flags. No time limit.",
        mode_f2n_title: "Flag to Name",
        mode_f2n_desc: "See a flag, then choose its name. Pick from 7 quiz types.",
        mode_n2f_title: "Name to Flag",
        mode_n2f_desc: "See a name, then choose its flag. The same 7 quiz types.",
        mode_classic_desc_n2f: "Find the right flag for 20 country names. No time limit.",
        mode_continent_desc_n2f: "Find flags from a single continent. 20 questions.",
        mode_capital_desc_n2f: "See a capital city, then find its country's flag. 20 questions.",
        mode_year_desc_n2f: "See a historical state and its years, then find its flag. 20 questions.",
        mode_time_desc_n2f: "Find as many flags as possible in 60 seconds.",
        mode_survival_desc_n2f: "30 questions, 3 lives. Three wrong flags and the game is over.",
        mode_combo_desc_n2f: "Endless mixed questions, 90 seconds, one life. Every answer is a flag.",
        mode_tf_title: "True or False",
        mode_tf_desc: "Does this name match the flag? Decide before the clock runs out. 20 questions.",
        mode_blur_title: "Blur Reveal",
        mode_blur_desc: "The flag starts blurry and slowly sharpens. Answer early for more XP. 20 questions.",
        mode_sub_title: "Region Showdown",
        mode_sub_desc: "Pick a country, then guess the flags of its subdivisions or territories.",
        showdownScopeSub: "What do you want to be quizzed on?",
        diffInfoTrueFalse: "Difficulty sets the time per question ({values} s).",
        diffInfoOptions: "Difficulty sets the number of options ({values}).",
        diffInfoBlur: "Difficulty sets the reveal time ({values} s) and the number of options.",
        diffInfoOdd: "Difficulty sets the number of flags ({values}).",
        mode_odd_title: "Odd One Out",
        mode_odd_desc: "Spot the flag from a different continent. 20 questions.",
        quizMoreModes: "More Game Modes",
        dirF2N: "Flag → Name",
        dirN2F: "Name → Flag",
        quizPromptPickFlag: "Which one is its flag?",
        quizPromptPickCapital: "Which flag belongs to the country with this capital?",
        quizPromptPickYear: "Which flag did this state use?",
        quizPromptTrueFalse: "Is this the flag of {countryName}?",
        quizPromptOdd: "Which flag is from a different continent?",
        tfTrue: "True",
        tfFalse: "False",
        oddReveal: "{odd} is from {region}. The other flags are from {group}.",
        choiceInputDisabledHint: "Input Mode is unavailable for this quiz",
        mode_continent_title: "Continent Clash",
        mode_continent_desc: "Focus on flags from a single continent. 20 questions.",
        mode_capital_title: "Capital Guess",
        mode_capital_desc: "Guess the capital city based on the flag. 20 questions.",
        mode_year_title: "Year Guess",
        mode_year_desc: "Guess the year associated with historical flags. 20 questions.",
        mode_time_title: "Time Attack",
        mode_time_desc: "Answer as many questions as possible in 60 seconds.",
        mode_survival_title: "Survival Mode",
        mode_survival_desc: "30 questions, 3 lives. Three mistakes and the game is over.",
        mode_combo_title: "Combo Challenge",
        mode_combo_desc: "Infinite mixed questions, 90 seconds, one life. The ultimate Flag-X challenge!",
        lib_official_title: "Official Countries",
        lib_subdivisions_title: "Subdivisions",
        lib_territories_title: "Territories",
        lib_unofficial_title: "Unofficial",
        lib_historical_title: "Historical",
        lib_organizations_title: "World Organizations",
        lib_continent_title: "Continent Flags",
        lib_official_desc: "All internationally recognized sovereign states.",
        lib_subdivisions_desc: "Administrative divisions at every level. Level 1 is available now; deeper levels are coming soon.",
        showdown_sub_desc: "First-level administrative divisions only. Second-level divisions and below are not included.",
        adminLevelSheetSub: "Choose an administrative level",
        adminLevel1: "Level 1", adminLevel1Desc: "Provinces, states, regions…",
        adminLevel2: "Level 2", adminLevel2Desc: "Municipalities, regencies, departments…",
        adminLevel3: "Level 3 & below", adminLevel3Desc: "Sub-districts, wards, villages…",
        comingSoon: "Soon",
        lib_territories_desc: "Dependent territories and overseas possessions.",
        lib_unofficial_desc: "Disputed territories and regions with contested sovereignty.",
        lib_historical_desc: "Flags formerly used by countries or regions that are no longer in official use.",
        lib_organizations_desc: "Flags of international organizations such as the UN, NATO, and the EU.",
        lib_continent_desc: "Official country flags organized by continent and geographic region.",
        subdivisionSelectionTitle: "Choose a Country",
        territorySelectionTitle: "Choose a Country",
        historicalSelectionTitle: "Choose a Country",
        playQuizBtn: "Play Quiz",
        viewBtn: "View",
        awesomeBtn: "AWESOME!",
        reachedInfo: "You've reached",
        levelUpInfo: "LEVEL UP!",
        vexillologyInfo: "Vexillology Corner",
        languageInfo: "Primary Language",
        regionInfo: "Region",
        populationInfo: "Population",
        establishedInfo: "Established",
        capitalInfo: "Capital",
        versionInfo: "v.1 (Beta Version)",
        saveBtn: "Save",
        cancelBtn: "Cancel",
        yourName: "Display Name",
        maxLevelInfo: "Max Level: 50",
        levelingSystem: "Leveling System",
        loginPrompt: "Log in to save your XP to the global leaderboard!",
        loginBtn: "Log in with Google",
        logoutBtn: "Log Out",
        usernameLabel: "Display Name (Rank)",
        homeLeaderboard: "Leaderboard",
        leaderboardTitle: "Top Players",
        leaderboardUser: "Player",
        leaderboardScore: "XP",
        disclaimerTitle: "Flag Accuracy Note",
        disclaimerText: "At Flag-X, our goal is to offer an engaging and comprehensive global flag challenge! Please note that some entries in the Subdivisions, Territories, and Historical Flags categories are labeled as Unofficial. This label means a flag has not been confirmed as officially adopted, but that doesn't always mean it is unused.\n\nSome are in real, documented use (even by local authorities) without formal adoption, while others are proposed designs, hypothetical or fan-made creations, modern reconstructions, or simply lack reliable documentation.\n\nIn some cases, an Unofficial entry may simply feature a region's coat of arms on a plain background (white, blue, or another color), or the flag of its capital city used to represent the region. Tap the Unofficial badge on any flag to learn what the label means for that specific flag.\n\nWhy include them? Because exploring a wider variety of flags—including rare, unfamiliar, or less-documented examples—can deepen your knowledge of world geography, history, and vexillology. It's also a great way to train your eyes to recognize distinctive symbols from around the world. Happy learning, and have fun!",
        toastNameBlank: "Name cannot be blank! ⚠️",
        toastNameSaved: "Name saved!",
        toastSaveFailed: "Failed to save. Try again.",
        btnSaving: "Saving...",
        maxLevelReached: "MAX LEVEL reached!",
        leaderboardError: "Failed to load leaderboard.",
        leaderboardErrorSub: "Check your internet connection and try again in a moment.",
        libNoFlags: "No flags available.",
        searchNoFlags: "No flags found.",
        searchTryDifferent: "Try a different keyword.",
        detailNoInfo: "No specific vexillology information available.",
        noDesignAvailable: "No design available.",
        libNoteModalTitle: "Note",
        libNoteBtnLabel: "More info",
        libNoteTypeDefault: "Please note that some entries under “{type}” are not listed because no flag design is available for them yet.",
        libNoteHistoricalDefault: "Please note that some historical flags of {country} are not listed because no flag design is available for them yet.",
        libNoteSkipped_default_one: "{names} is not listed because no flag design is available for it yet.",
        libNoteSkipped_default_many: "{names} are not listed because no flag designs are available for them yet.",
        libNoteSkipped_new_one: "{names} is not listed because it is newly created and no flag design is available for it yet.",
        libNoteSkipped_new_many: "{names} are not listed because they are newly created and no flag designs are available for them yet.",
        libNoteSkipped_outdated_one: "{names} is not listed because the only available flag design is outdated.",
        libNoteSkipped_outdated_many: "{names} are not listed because the only available flag designs are outdated.",
        libNoteNoDesignCountries: "Please note that some countries are not listed because none of their flag designs are available yet: {countries}.",
        libNoteNoEntries_subdivisions: "Some countries simply have no subdivisions to show: {countries}.",
        libNoteNoEntries_territories: "Some countries simply have no territories to show: {countries}.",
        libNoteNoEntries_historical: "Some countries simply have no historical flags to show: {countries}.",
        unofficialModalTitle: "Unofficial",
        unofficialModalText: "This flag has not been confirmed as officially adopted. That doesn't always mean it is unused; its exact status is simply unclear or unverified.\n\nIn some cases, particularly for certain regions, it may feature the region's coat of arms on a plain background (white, blue, or another color), or the flag of the region's capital city used to represent the region.\n\nThis flag is displayed for educational and vexillological purposes only.",
        unofficialModalText_unadopted: "This flag is in real, documented use, including by local authorities or institutions, but no formal adoption in law or regulation has been documented.\n\nIn other words, it functions as a de facto flag: it has been used and publicly displayed in documented contexts, yet its legal status as an officially adopted symbol remains unconfirmed.\n\nThis flag is displayed for educational and vexillological purposes only.",
        unofficialModalText_proposed: "This flag is a proposed design. It has been suggested as a possible flag for this place, but it has not been adopted and is not officially used.\n\nThis flag is displayed for educational and vexillological purposes only.",
        unofficialModalText_hypothetical: "This flag is a hypothetical design, such as a fan-made or imagined flag showing what this place might use. It has no official status and is not used by any authority.\n\nThis flag is displayed for educational and vexillological purposes only.",
        unofficialModalText_reconstructed: "This flag is a modern reconstruction. No reliably documented original flag survives, so this design is an estimate based on historical sources.\n\nThis flag is displayed for educational and vexillological purposes only.",
        unofficialSrcStatus: "Status source:",
        unofficialSrcImage: "Image source:",
        toastLoginSuccess: "Logged in successfully!",
        toastLoginFailed: "Login failed: ",
        leaderboardGuestCTA: "Log in to enter the global rankings and compete with others!",
        retryBtn: "Try Again",
        navHome: "Home",
        navPlay: "Play",
        navLibrary: "Library",
        navLeaderboard: "Rank",
        navHistory: "History",
        dayStreak: "day streak",
        shareScore: "Share Score",
        scoredCopied: "Score copied to clipboard!",
        missedFlagsTitle: "Flags to Review",
        missedFlagsShort: "Review",
        missedFlagsNone: "Perfect run — no mistakes!",
        correctAnswer: "Correct:",
        wrongAnswer: "Answer:",
        correctCapital: "Capital:",
        wrongCapital: "Capital:",
        bookmarkAdded: "Bookmarked! ⭐",
        bookmarkRemoved: "Bookmark removed",
        noBookmarksMsg: "No bookmarks yet! Star flags in the library.",
        noBookmarksSub: "Explore the library and click the star icon on any flag to save it here for a quick study session!",
        notEnoughBookmarks: "Add at least 4 bookmarked flags to start a quiz.",
        notEnoughBookmarksCapital: "Add at least 4 bookmarked flags with a capital city to start this quiz.",
        bookmarkQuizTypeModalTitle: "Choose Quiz Type",
        bookmarkQuizFlagDesc: "Guess the name from the flag",
        bookmarkQuizCapitalDesc: "Guess the capital city",
        lib_bookmarks_title: "My Bookmarks",
        lib_bookmarks_desc: "Save your favorite flags for quick access and focused study.",
        startBookmarkQuiz: "Study Quiz",
        startBookmarkQuizCapital: "Capital Quiz",
        onboardingWelcomeTitle: "Welcome to Flag-X!",
        onboardingWelcomeText: "Test your knowledge of world flags—from official countries and subdivisions to historical flags and more.",
        onboardingXpTitle: "Earn XP & Level Up",
        onboardingXpText: "Answer correctly to earn XP. Reach Level 50 and compete on the global leaderboard!",
        onboardingStreakTitle: "Build Your Streak",
        onboardingStreakText: "Play every day to keep your streak alive, bookmark flags to study, and share your best scores!",
        skipBtn: "Skip",
        nextBtn: "Next",
        letsGoBtn: "LET'S GO!",
        settingsTypeName: "Input Mode",
        typeNameLabel: "Type the Answer",
        typeNamePlaceholder: "Type country name...",
        settingsSound: "Sound",
        soundLabel: "Sound Effects",
        submitBtn: "Submit",
        resCorrect: "Correct",
        resWrong: "Wrong",
        resAccuracy: "Accuracy",
        resTimeout: "Timeout",
        resAvgTime: "Avg. Time",
        historyTitle: "Quiz History",
        homeHistory: "Quiz History",
        shareCardTitle: "Share Your Score",
        downloadBtn: "Save",
        shareBtn: "Share",
        tabAllTime: "All Time",
        tabThisWeek: "This Week",
        leaderboardWeeklyReset: "WEEKLY RESET",
        leaderboardResetsIn: "Resets in",
        leaderboardYou: "You",
        leaderboardSortXP: "XP",
        leaderboardSortStreak: "Streak",
        profileTotalQuizzes: "Total Quizzes",
        profileAccuracy: "Accuracy",
        profileRank: "Rank",
        profileGlobalRank: "Global Rank",
        profileLevelLabel: "Level",
        profileMemberSince: "Member since {date}",
        profileBestStreak: "Best Streak",
        profileTotalQuizzesDesc: "Quizzes played",
        profileMotivationNew: "Keep learning!",
        profileMotivationExcellent: "Amazing! You're a flag master!",
        profileMotivationGreat: "Great work! Keep it up!",
        profileMotivationGood: "Good effort! Keep practicing!",
        profileMotivationPractice: "Keep practicing!",
        achievementSheetTitle: "Achievements",
        homeQuickExplore: "Quick Explore",
        leaderboardStreak: "Streak",
        switchModalTitle: "Switch Quiz Mode?",
        switchModalDesc: "Changing the input mode during a quiz will reset all of your current quiz progress.",
        confirmSwitchBtn: "Yes, Reset",
        cancelSwitchBtn: "Cancel",
        notifModalTitle: "Enable Reminders?",
        notifModalDesc: "We'll send you a daily notification to help keep your Streak alive!",
        confirmLogoutTitle: "Log Out?",
        confirmLogoutDesc: "You'll need to log in again to save your progress to the leaderboard.",
        confirmLogoutBtn: "Yes, Log Out",
        deleteAccountBtn: "Delete Account",
        deleteAccountTitle: "Delete Account?",
        deleteAccountDesc: "This permanently deletes your account, XP, streak, achievements, and leaderboard entry. You will be asked to sign in with Google again to confirm. This cannot be undone.",
        deleteAccountConfirmBtn: "Yes, Delete",
        accountDeleted: "Your account has been deleted.",
        deleteAccountFailed: "Could not delete the account. Please try again.",
        deleteAccountMismatch: "Please choose the same Google account you are logged in with.",
        privacyPolicyLink: "Privacy Policy",
        overlayBlockedTitle: "Permission Blocked",
        overlayBlockedText: "It looks like another app running on your screen is preventing this permission popup from working properly. It's a safety measure to prevent anything from interfering behind the scenes.\n\nTry closing any floating bubbles or widgets first, then tap the bell icon to try again. Nothing floating around? Check your phone's app settings for anything with \"display over other apps\" enabled and turn it off if needed. Still stuck? A quick restart usually clears it up.",
        notifLaterBtn: "Maybe Later",
        notifAllowBtn: "Allow",
        historyEmptyTitle: "No History Yet",
        historyEmptyDesc: "Play your first quiz and become a flag master!",
        streakLegendary: "Legendary dedication! 🏆",
        streakOnFire: "You're on fire! Keep it going!",
        streakWeekly: "One-week streak! Amazing consistency!",
        streakBonusSub: "Applied to all quiz XP while your streak is active",
        leaderboardNoData: "No data for this period.",
        leaderboardNoDataSub: "Be the first to claim the top spot on the leaderboard!",
        notifGrantedTitle: "Flag-X Reminders Active!",
        notifGrantedBody: "Great! We'll remind you to keep your Streak alive.",
        notifNotSupported: "Notifications are not supported on this browser.",
        notifAlreadyActive: "🔔 Streak reminders are already active!",
        notifBlocked: "Notifications are blocked. Enable them in your browser settings.",
        switchDiffModalTitle: "Change Difficulty?",
        switchDiffModalDesc: "Changing the difficulty during a quiz will reset all of your current quiz progress.",
        filterModalTitle: "Filter by Mode",
        sortModalTitle: "Sort By",
        filterAll: "All Modes",
        sortNewest: "Newest First",
        sortHighest: "Highest XP",
        deleteModalTitle: "Delete History",
        delete24h: "Last 24 Hours",
        delete7d: "Last 7 Days",
        delete30d: "Last 30 Days",
        deleteAll: "All History",
        deleteConfirmTitle: "Delete History?",
        confirmDeleteBtn: "Yes, Delete",
        historyDeleted: "History deleted!",
        deleteConfirm24h: "This will permanently delete all quiz history from the last 24 hours. This action cannot be undone.",
        deleteConfirm7d: "This will permanently delete all quiz history from the last 7 days. This action cannot be undone.",
        deleteConfirm30d: "This will permanently delete all quiz history from the last 30 days. This action cannot be undone.",
        deleteConfirmAll: "This will permanently delete ALL of your quiz history. This action cannot be undone.",
        diffDisabledHint: "Difficulty is locked while Input Mode is active",
        typeCapitalPlaceholder: "Type the capital city...",
        typeSubdivisionPlaceholder: "Type the region name...",
        typeOrgPlaceholder: "Type the organization name...",
        yearInputDisabledHint: "Input Mode is unavailable for Year Guess",
        inputModeLocked: "Reach Level 10 to unlock Input Mode",
        usernamePlaceholder: "Your name...",
        guestName: "Guest Explorer",
        flagOfTheDay: "Flag of the Day",
        loadingLeaderboard: "Loading Leaderboard...",
        generatingFunFact: "Generating Fun Facts...",
        mode_daily_title: "Daily Challenge",
        mode_daily_desc: "10 questions for everyone today. Can you beat your friends?",
        dailyCompleted: "✅ Already completed today! Come back tomorrow.",
        dailyCompletedTitle: "See You Tomorrow!",
        feedbackModalTitle: "Send Feedback",
        feedbackTypeLabel: "What's this about?",
        feedbackTypeFlag: "Suggest a Flag",
        feedbackTypeCorrection: "Report Wrong Info",
        feedbackTypeFeature: "Suggest a Feature",
        feedbackTypeBug: "Report a Bug",
        feedbackEntityLabel: "Related Country/Region (Optional)",
        feedbackEntityPlaceholder: "e.g. Kazakhstan, Tibet...",
        feedbackMessageLabel: "Your Message",
        feedbackMessagePlaceholder: "Tell us more...",
        feedbackSubmitBtn: "Send Feedback",
        feedbackErrorEmpty: "Please write your message first.",
        feedbackErrorType: "Please choose a category first.",
        feedbackCooldown: "Please wait a moment before sending again.",
        feedbackSending: "Sending...",
        feedbackSuccess: "✅ Thank you! Your feedback has been sent.",
        feedbackFailed: "Failed to send. Please try again.",
        homeHeroTagline: "Learn flags. Beat quizzes. Climb the leaderboard.",
        fotdTagline: "A new flag to discover, every single day.",
        streakKeepGoing: "Keep it going!",
        leaderboardViewAll: "View All",
        reviewSub: "See wrong answers",
        shareScoreSub: "Challenge friends",
        backToQuizModesSub: "Choose a mode",
        backToBookmarksSub: "Back to your list",
        legacyDataRestored: "🎉 Your old progress has been restored!",
        quizSetupTitle: "Set Up Your Quiz",
        setupSkillLabel: "Your Level",
        skillNewbie: "Beginner",
        skillNewbieSub: "Popular flags · Easy",
        skillCasual: "Intermediate",
        skillCasualSub: "All flags · Normal",
        skillExpert: "Expert",
        skillExpertSub: "Rare flags · Hard",
        setupSkillNoteNewbie: "Only popular countries, with random options instead of look-alike flags.",
        setupSkillNoteThin: "This continent has too few popular flags, so all of its flags are used.",
        setupSkillNoteNA: "This quiz doesn't use a popular-flag pool. Your level only suggests a difficulty.",
        setupSkillNoteLocked: "Level is locked because Bookmark quizzes only use the flags you've saved.",
        setupSkillNoteCasual: "All flags from the quiz pool, with look-alike options mixed in.",
        setupSkillNoteExpert: "Mostly lesser-known flags, with a few popular ones mixed in. Look-alike options still appear.",      
        setupSkillNoteBonus: "Expert + Hard: +{pct}% XP on every correct answer.",
        setupStartBtn: "Start",
        leaderboardInvite: "Invite your friends to play and fill the leaderboard!",
        // --- Starter Flags ---
        starterTitle: "Starter Flags",
        starterKicker: "New here?",
        starterHomeSub: "3 quick rounds · +100 XP",
        starterHomeSubDone: "Done! Tap to replay (no XP)",
        starterDoneBadge: "Done",
        starterOfferText: "It looks like you're new to the game. Would you like to learn some Starter Flags?",
        starterStartBtn: "Let's learn!",
        starterSkipToast: "You can open Starter Flags anytime from Home",
        starterRoundLabel: "Round {n}/{total}",
        starterRevealed: "{n}/{total} revealed",
        starterQuizCta: "Quiz me!",
        starterNice: "Nice!",
        starterRemember: "Remember:",
        starterGotIt: "Got it",
        starterDoneTitle: "You're a Rookie!",
        starterDoneText: "You learned {total} flags · {first}/{total} right on the first try",
        starterBadgeNote: "Rookie badge unlocked",
        starterLevelUp: "Level up! Lv. {from} → Lv. {to}",
        starterReplayNote: "Practice run: your XP was already claimed.",
        starterPlayClassic: "Play Classic (Beginner)",
        starterBackHome: "Back to Home",
        starterPhaseLearn: "Learn",
        starterPhaseQuiz: "Quiz",
        starterRevealMore: "Reveal {n} more",
        starterWrongTitle: "Not quite!",
        starterPractice: "Practice",
        starterDoneSub: "You've learned your first {total} flags. Time to test them!",
        starterStatFlags: "Flags",
        starterStatFirst: "First try",
        starterStatRounds: "Rounds",
        starterCollection: "Your new flags",
        starterHomeSubForfeit: "Tap to practice (no badge or XP)",
        starterQuitTitle: "Leave Starter Flags?",
        starterQuitDesc: "If you leave now, you'll lose your progress and you won't get:",
        starterQuitBadge: "Your Rookie badge",
        starterQuitNote: "You can always try Starter Flags again, but these rewards will no longer be available.",
        starterQuitStay: "Keep playing",
        starterQuitLeave: "Leave anyway",
        // --- Achievements ---
        achievementModalTitle: "Achievement Unlocked!",
        achievementsUnlockedMulti: "{n} achievements unlocked!",
        achievementModalProgress: "{n}/{total} badges collected",
        achievementLoginToUnlock: "Log in to unlock",
        achievementGuestNote: "Rookie and First Quiz are saved on this device. Log in to unlock every badge and keep them forever."
},
    id: {
        totalScoreLabel: "XP",
        homeSubtitle: "Uji Pengetahuanmu tentang Dunia",
        homePlayQuiz: "Main Kuis",
        homeFlagLibrary: "Pustaka Bendera",
        quizModesTitle: "Mode Kuis",
        backToMenu: "Kembali ke Menu",
        continentClashTitle: "Pilih Benua",
        backToQuizModes: "Kembali ke Mode Kuis",
        backToBookmarks: "Kembali ke Bookmark",
        quizScore: "XP",
        quizStreakLabel: "Streak",
        quizLivesLabel: "Nyawa",
        timerSecLabel: "detik tersisa",
        quizEnd: "Akhiri Kuis",
        resultsTitle: "Kuis Selesai!",
        resultsFinalScore: "XP Diperoleh",
        resultsPlayAgain: "Main Lagi",
        libraryTitle: "Pustaka Bendera",
        continentLibraryTitle: "Pilih Benua",
        backToLibrary: "Kembali ke Pustaka",
        backButton: "Kembali",
        endQuizModalTitle: "Akhiri Kuis?",
        endQuizModalText: "Kamu yakin ingin mengakhiri kuis ini? XP yang diperoleh akan disimpan.",
        endQuizModalYes: "Ya, Akhiri",
        endQuizModalCancel: "Batal",
        footer: "Flag-X © 2025. Hak Cipta Dilindungi.",
        settingsSectionLabel: "Pengaturan",
        settingsLanguage: "Bahasa",
        settingsDifficulty: "Tingkat Kesulitan",
        difficultyEasy: "Mudah",
        difficultyNormal: "Normal",
        difficultyHard: "Sulit",
        settingsContact: "Kontak",
        quizPromptFlag: "Bendera apakah ini?",
        quizPromptGuessCapital: "Apa ibu kota dari {countryName}?",
        quizPromptYear: "Bendera ini berasal dari tahun berapa?",
        resultsMessage: "Kamu mendapatkan {score} XP!",
        timeAttackResultMessage: "Kamu menjawab {questions} soal dan mendapatkan {score} XP!",
        survivalResultMessage: "Kamu bertahan hingga {questions} soal dan mendapatkan {score} XP!",
        comboResultMessage: "Kamu bertahan selama {questions} soal dalam Combo Challenge dan mendapatkan {score} XP!",
        viewDetailBtn: "Lihat Detail",
        funFact: "Fakta Menarik",
        closeBtn: "Tutup",
        geminiError: "Maaf, batas harian kami sudah tercapai. Silakan coba lagi besok!",
        searchPlaceholder: "Cari bendera...",
        searchCountryPlaceholder: "Cari negara...",
        mode_classic_title: "Mode Klasik",
        mode_classic_desc: "Tebak 20 bendera negara resmi. Tanpa batas waktu.",
        mode_f2n_title: "Bendera ke Nama",
        mode_f2n_desc: "Lihat bendera, lalu pilih namanya. Pilih dari 7 jenis kuis.",
        mode_n2f_title: "Nama ke Bendera",
        mode_n2f_desc: "Lihat nama, lalu pilih benderanya. 7 jenis kuis yang sama.",
        mode_classic_desc_n2f: "Cari bendera yang tepat untuk 20 nama negara. Tanpa batas waktu.",
        mode_continent_desc_n2f: "Cari bendera dari satu benua saja. 20 soal.",
        mode_capital_desc_n2f: "Lihat nama ibu kota, lalu cari bendera negaranya. 20 soal.",
        mode_year_desc_n2f: "Lihat negara bersejarah beserta tahunnya, lalu cari benderanya. 20 soal.",
        mode_time_desc_n2f: "Temukan sebanyak mungkin bendera dalam 60 detik.",
        mode_survival_desc_n2f: "30 soal, 3 nyawa. Tiga bendera salah dan permainan berakhir.",
        mode_combo_desc_n2f: "Soal campuran tanpa batas, 90 detik, satu nyawa. Semua jawabannya bendera.",
        mode_tf_title: "Benar atau Salah",
        mode_tf_desc: "Apakah nama ini cocok dengan benderanya? Putuskan sebelum waktu habis. 20 soal.",
        mode_blur_title: "Blur Reveal",
        mode_blur_desc: "Bendera mulai buram lalu perlahan makin jelas. Jawab lebih awal, XP lebih besar. 20 soal.",
        mode_sub_title: "Adu Daerah",
        mode_sub_desc: "Pilih negara, lalu tebak bendera subdivisi atau wilayahnya.",
        showdownScopeSub: "Mau diuji tentang apa?",
        diffInfoTrueFalse: "Tingkat kesulitan mengatur waktu per soal ({values} detik).",
        diffInfoOptions: "Tingkat kesulitan mengatur jumlah pilihan ({values}).",
        diffInfoBlur: "Tingkat kesulitan mengatur lama bendera terbuka ({values} detik) dan jumlah pilihan.",
        diffInfoOdd: "Tingkat kesulitan mengatur jumlah bendera ({values}).",
        mode_odd_title: "Cari yang Beda",
        mode_odd_desc: "Temukan bendera dari benua yang berbeda. 20 soal.",
        quizMoreModes: "Mode Lainnya",
        dirF2N: "Bendera → Nama",
        dirN2F: "Nama → Bendera",
        quizPromptPickFlag: "Yang mana benderanya?",
        quizPromptPickCapital: "Bendera mana yang milik negara dengan ibu kota ini?",
        quizPromptPickYear: "Bendera mana yang dipakai negara ini?",
        quizPromptTrueFalse: "Apakah ini bendera {countryName}?",
        quizPromptOdd: "Bendera mana yang berasal dari benua berbeda?",
        tfTrue: "Benar",
        tfFalse: "Salah",
        oddReveal: "{odd} berasal dari {region}. Bendera lainnya dari {group}.",
        choiceInputDisabledHint: "Mode Input tidak tersedia untuk kuis ini",
        mode_continent_title: "Continent Clash",
        mode_continent_desc: "Fokus pada bendera dari satu benua. 20 soal.",
        mode_capital_title: "Tebak Ibu Kota",
        mode_capital_desc: "Tebak ibu kota berdasarkan benderanya. 20 soal.",
        mode_year_title: "Tebak Tahun",
        mode_year_desc: "Tebak tahun yang terkait dengan bendera bersejarah. 20 soal.",
        mode_time_title: "Time Attack",
        mode_time_desc: "Jawab sebanyak mungkin soal dalam 60 detik.",
        mode_survival_title: "Mode Bertahan",
        mode_survival_desc: "30 soal, 3 nyawa. Tiga kesalahan dan permainan berakhir.",
        mode_combo_title: "Combo Challenge",
        mode_combo_desc: "Soal campuran tanpa batas, 90 detik, satu nyawa. Tantangan Flag-X yang sesungguhnya!",
        lib_official_title: "Negara Resmi",
        lib_subdivisions_title: "Subdivisi",
        lib_territories_title: "Wilayah",
        lib_unofficial_title: "Tidak Resmi",
        lib_historical_title: "Bersejarah",
        lib_organizations_title: "Organisasi Dunia",
        lib_continent_title: "Bendera Benua",
        lib_official_desc: "Semua negara berdaulat yang diakui secara internasional.",
        lib_subdivisions_desc: "Pembagian administratif di semua level. Level 1 sudah tersedia, level di bawahnya segera hadir.",
        showdown_sub_desc: "Hanya mencakup divisi administratif tingkat pertama. Divisi tingkat kedua dan seterusnya tidak termasuk.",
        adminLevelSheetSub: "Pilih level administratif",
        adminLevel1: "Level 1", adminLevel1Desc: "Provinsi, negara bagian, wilayah…",
        adminLevel2: "Level 2", adminLevel2Desc: "Munisipalitas, kabupaten, departemen…",
        adminLevel3: "Level 3 ke bawah", adminLevel3Desc: "Kecamatan, kelurahan, desa…",
        comingSoon: "Segera",
        lib_territories_desc: "Wilayah dependensi dan wilayah seberang laut.",
        lib_unofficial_desc: "Wilayah sengketa dan kawasan dengan status kedaulatan yang masih diperdebatkan.",
        lib_historical_desc: "Bendera yang pernah digunakan oleh negara atau wilayah, tetapi kini sudah tidak digunakan secara resmi.",
        lib_organizations_desc: "Bendera organisasi internasional seperti PBB, NATO, dan UE.",
        lib_continent_desc: "Bendera negara resmi yang dikelompokkan berdasarkan benua dan kawasan geografis.",
        subdivisionSelectionTitle: "Pilih Negara",
        territorySelectionTitle: "Pilih Negara",
        historicalSelectionTitle: "Pilih Negara",
        playQuizBtn: "Main Kuis",
        viewBtn: "Lihat",
        awesomeBtn: "KEREN!",
        reachedInfo: "Kamu telah mencapai",
        levelUpInfo: "NAIK LEVEL!",
        vexillologyInfo: "Vexillology Corner",
        languageInfo: "Bahasa Utama",
        regionInfo: "Wilayah",
        populationInfo: "Populasi",
        establishedInfo: "Didirikan",
        capitalInfo: "Ibu Kota",
        versionInfo: "v.1 (Versi Beta)",
        saveBtn: "Simpan",
        cancelBtn: "Batal",
        yourName: "Nama Tampilan",
        maxLevelInfo: "Level Maks: 50",
        levelingSystem: "Sistem Level",
        loginPrompt: "Masuk untuk menyimpan XP-mu ke papan peringkat global!",
        loginBtn: "Masuk dengan Google",
        logoutBtn: "Keluar",
        usernameLabel: "Nama Tampilan (Peringkat)",
        homeLeaderboard: "Papan Peringkat",
        leaderboardTitle: "Pemain Teratas",
        leaderboardUser: "Pemain",
        leaderboardScore: "XP",
        disclaimerTitle: "Catatan Akurasi Bendera",
        disclaimerText: "Di Flag-X, tujuan kami adalah menghadirkan tantangan bendera dunia yang menarik dan komprehensif! Perlu diketahui bahwa beberapa entri dalam kategori Subdivisions, Territories, dan Historical Flags diberi label Unofficial. Label ini berarti bendera tersebut belum dipastikan telah ditetapkan secara resmi, tetapi bukan berarti bendera itu tidak digunakan.\n\nSebagian memang digunakan dan terdokumentasi (bahkan oleh pemerintah daerah) tanpa penetapan resmi, sedangkan sebagian lainnya berupa desain usulan, desain hipotetis atau buatan penggemar, rekonstruksi modern, atau desain yang belum memiliki dokumentasi yang andal.\n\nDalam beberapa kasus, entri berlabel Unofficial mungkin hanya menampilkan lambang suatu wilayah di atas latar polos (putih, biru, atau warna lain), atau bendera ibu kota wilayah tersebut yang digunakan untuk mewakili wilayah itu. Ketuk badge Unofficial pada bendera mana pun untuk mengetahui arti label tersebut pada bendera itu.\n\nMengapa entri-entri tersebut tetap kami sertakan? Karena menjelajahi beragam bendera—termasuk yang langka, kurang dikenal, atau minim dokumentasi—dapat memperluas pengetahuanmu tentang geografi dunia, sejarah, dan vexillology. Ini juga menjadi cara yang menyenangkan untuk melatih kemampuanmu mengenali simbol-simbol khas dari berbagai penjuru dunia. Selamat belajar dan selamat bermain!",
        toastNameBlank: "Nama tidak boleh kosong! ⚠️",
        toastNameSaved: "Nama berhasil disimpan!",
        toastSaveFailed: "Gagal menyimpan. Coba lagi.",
        btnSaving: "Menyimpan...",
        maxLevelReached: "LEVEL MAKS tercapai!",
        leaderboardError: "Gagal memuat papan peringkat.",
        leaderboardErrorSub: "Periksa koneksi internetmu dan coba lagi sebentar lagi.",
        libNoFlags: "Tidak ada bendera yang tersedia.",
        searchNoFlags: "Bendera tidak ditemukan.",
        searchTryDifferent: "Coba kata kunci lain.",
        detailNoInfo: "Tidak ada informasi vexillology yang tersedia.",
        noDesignAvailable: "Tidak ada desain yang tersedia.",
        libNoteModalTitle: "Catatan",
        libNoteBtnLabel: "Info lebih lanjut",
        libNoteTypeDefault: "Perlu diketahui bahwa beberapa entri di “{type}” tidak ditampilkan karena belum ada desain benderanya.",
        libNoteHistoricalDefault: "Perlu diketahui bahwa beberapa bendera bersejarah {country} tidak ditampilkan karena belum ada desain benderanya.",
        libNoteSkipped_default_one: "{names} tidak ditampilkan karena belum ada desain benderanya.",
        libNoteSkipped_default_many: "{names} tidak ditampilkan karena belum ada desain benderanya.",
        libNoteSkipped_new_one: "{names} tidak ditampilkan karena baru dibentuk dan belum ada desain benderanya.",
        libNoteSkipped_new_many: "{names} tidak ditampilkan karena baru dibentuk dan belum ada desain benderanya.",
        libNoteSkipped_outdated_one: "{names} tidak ditampilkan karena desain bendera yang tersedia sudah usang.",
        libNoteSkipped_outdated_many: "{names} tidak ditampilkan karena desain bendera yang tersedia sudah usang.",
        libNoteNoDesignCountries: "Perlu diketahui bahwa beberapa negara tidak ditampilkan karena belum ada satu pun desain benderanya: {countries}.",
        libNoteNoEntries_subdivisions: "Beberapa negara memang tidak memiliki subdivisi untuk ditampilkan: {countries}.",
        libNoteNoEntries_territories: "Beberapa negara memang tidak memiliki wilayah untuk ditampilkan: {countries}.",
        libNoteNoEntries_historical: "Beberapa negara memang tidak memiliki bendera bersejarah untuk ditampilkan: {countries}.",
        unofficialModalTitle: "Tidak Resmi",
        unofficialModalText: "Bendera ini belum dipastikan telah ditetapkan secara resmi. Namun, bukan berarti bendera ini tidak digunakan; status pastinya masih belum jelas atau belum terverifikasi.\n\nDalam beberapa kasus, khususnya pada wilayah tertentu, bendera ini mungkin menampilkan lambang daerah di atas latar polos (putih, biru, atau warna lain), atau bendera ibu kota wilayah tersebut yang digunakan untuk mewakili wilayah itu.\n\nBendera ini ditampilkan hanya untuk tujuan edukasi dan vexillology.",
        unofficialModalText_unadopted: "Bendera ini memang digunakan secara nyata dan terdokumentasi, termasuk oleh pemerintah daerah atau institusi setempat, tetapi tidak ada penetapan resmi melalui undang-undang atau peraturan yang terdokumentasi.\n\nDengan kata lain, bendera ini berfungsi sebagai bendera de facto: telah digunakan dan ditampilkan secara publik dalam berbagai konteks yang terdokumentasi, namun status hukumnya sebagai simbol yang ditetapkan secara resmi belum dapat dipastikan.\n\nBendera ini ditampilkan hanya untuk tujuan edukasi dan vexillology.",
        unofficialModalText_proposed: "Bendera ini merupakan desain usulan yang diajukan sebagai salah satu kemungkinan bendera untuk wilayah tersebut, tetapi belum ditetapkan dan tidak digunakan secara resmi.\n\nBendera ini ditampilkan hanya untuk tujuan edukasi dan vexillology.",
        unofficialModalText_hypothetical: "Bendera ini merupakan desain hipotetis, misalnya desain buatan penggemar atau desain imajiner yang menggambarkan bendera yang mungkin digunakan oleh wilayah tersebut. Bendera ini tidak memiliki status resmi dan tidak digunakan oleh otoritas mana pun.\n\nBendera ini ditampilkan hanya untuk tujuan edukasi dan vexillology.",
        unofficialModalText_reconstructed: "Bendera ini merupakan rekonstruksi modern. Tidak ada bendera asli yang masih bertahan dengan dokumentasi yang andal, sehingga desain ini merupakan perkiraan berdasarkan sumber-sumber sejarah.\n\nBendera ini ditampilkan hanya untuk tujuan edukasi dan vexillology.",
        unofficialSrcStatus: "Sumber status:",
        unofficialSrcImage: "Sumber gambar:",
        toastLoginSuccess: "Berhasil masuk!",
        toastLoginFailed: "Gagal masuk: ",
        leaderboardGuestCTA: "Masuk untuk mengikuti peringkat global dan bersaing dengan pemain lain!",
        retryBtn: "Coba Lagi",
        navHome: "Beranda",
        navPlay: "Main",
        navLibrary: "Pustaka",
        navLeaderboard: "Peringkat",
        navHistory: "Riwayat",
        dayStreak: "hari berturut-turut",
        shareScore: "Bagikan Skor",
        scoredCopied: "Skor disalin ke clipboard!",
        missedFlagsTitle: "Bendera untuk Ditinjau",
        missedFlagsShort: "Tinjau",
        missedFlagsNone: "Sempurna — tanpa kesalahan!",
        correctAnswer: "Benar:",
        wrongAnswer: "Jawaban:",
        correctCapital: "Ibu Kota:",
        wrongCapital: "Ibu Kota:",
        bookmarkAdded: "Ditambahkan ke Bookmark! ⭐",
        bookmarkRemoved: "Bookmark dihapus",
        noBookmarksMsg: "Belum ada bookmark! Tandai bendera di pustaka.",
        noBookmarksSub: "Jelajahi pustaka dan klik ikon bintang pada bendera mana pun untuk menyimpannya di sini agar mudah dipelajari.",
        notEnoughBookmarks: "Tambahkan setidaknya 4 bendera ke Bookmark untuk memulai kuis.",
        notEnoughBookmarksCapital: "Tambahkan setidaknya 4 bendera ke Bookmark yang memiliki ibu kota untuk memulai kuis ini.",
        bookmarkQuizTypeModalTitle: "Pilih Jenis Kuis",
        bookmarkQuizFlagDesc: "Tebak nama dari benderanya",
        bookmarkQuizCapitalDesc: "Tebak ibu kotanya",
        lib_bookmarks_title: "Bookmark Saya",
        lib_bookmarks_desc: "Simpan bendera favoritmu untuk akses cepat dan sesi belajar yang lebih fokus.",
        startBookmarkQuiz: "Kuis Belajar",
        startBookmarkQuizCapital: "Kuis Ibu Kota",
        onboardingWelcomeTitle: "Selamat Datang di Flag-X!",
        onboardingWelcomeText: "Uji pengetahuanmu tentang bendera dunia—dari negara resmi dan subdivisi hingga bendera bersejarah dan banyak lagi.",
        onboardingXpTitle: "Kumpulkan XP & Naik Level",
        onboardingXpText: "Jawab dengan benar untuk mendapatkan XP. Capai Level 50 dan bersaing di papan peringkat global!",
        onboardingStreakTitle: "Bangun Streak-mu",
        onboardingStreakText: "Main setiap hari untuk menjaga streak tetap aktif, simpan bendera untuk dipelajari, dan bagikan skor terbaikmu!",
        skipBtn: "Lewati",
        nextBtn: "Lanjut",
        letsGoBtn: "AYO MULAI!",
        settingsTypeName: "Mode Input",
        typeNameLabel: "Ketik Jawaban",
        typeNamePlaceholder: "Ketik nama negara...",
        settingsSound: "Suara",
        soundLabel: "Efek Suara",
        submitBtn: "Kirim",
        resCorrect: "Benar",
        resWrong: "Salah",
        resAccuracy: "Akurasi",
        resTimeout: "Habis Waktu",
        resAvgTime: "Rata-rata Waktu",
        historyTitle: "Riwayat Kuis",
        homeHistory: "Riwayat Kuis",
        shareCardTitle: "Bagikan Skormu",
        downloadBtn: "Simpan",
        shareBtn: "Bagikan",
        tabAllTime: "Sepanjang Masa",
        tabThisWeek: "Minggu Ini",
        leaderboardWeeklyReset: "RESET MINGGUAN",
        leaderboardResetsIn: "Reset dalam",
        leaderboardYou: "Kamu",
        leaderboardSortXP: "XP",
        leaderboardSortStreak: "Streak",
        profileTotalQuizzes: "Total Kuis",
        profileAccuracy: "Akurasi",
        profileRank: "Peringkat",
        profileGlobalRank: "Peringkat Global",
        profileLevelLabel: "Level",
        profileMemberSince: "Bergabung sejak {date}",
        profileBestStreak: "Streak Terbaik",
        profileTotalQuizzesDesc: "Kuis dimainkan",
        profileMotivationNew: "Terus belajar!",
        profileMotivationExcellent: "Luar biasa! Kamu memang master bendera!",
        profileMotivationGreat: "Kerja bagus! Terus pertahankan!",
        profileMotivationGood: "Usaha bagus! Terus berlatih!",
        profileMotivationPractice: "Terus berlatih!",
        achievementSheetTitle: "Pencapaian",
        homeQuickExplore: "Jelajah Cepat",
        leaderboardStreak: "Streak",
        switchModalTitle: "Ganti Mode Kuis?",
        switchModalDesc: "Mengubah mode input di tengah kuis akan mengatur ulang seluruh progres kuis yang sedang berjalan.",
        confirmSwitchBtn: "Ya, Atur Ulang",
        cancelSwitchBtn: "Batal",
        notifModalTitle: "Aktifkan Pengingat?",
        notifModalDesc: "Kami akan mengirimkan notifikasi harian untuk membantumu menjaga Streak tetap aktif!",
        confirmLogoutTitle: "Keluar Akun?",
        confirmLogoutDesc: "Kamu perlu masuk kembali untuk menyimpan progres ke papan peringkat.",
        confirmLogoutBtn: "Ya, Keluar",
        deleteAccountBtn: "Hapus Akun",
        deleteAccountTitle: "Hapus Akun?",
        deleteAccountDesc: "Ini menghapus permanen akun, XP, streak, pencapaian, dan entri papan peringkatmu. Kamu akan diminta login dengan Google lagi sebagai konfirmasi. Tindakan ini tidak bisa dibatalkan.",
        deleteAccountConfirmBtn: "Ya, Hapus",
        accountDeleted: "Akunmu sudah dihapus.",
        deleteAccountFailed: "Akun gagal dihapus. Coba lagi.",
        deleteAccountMismatch: "Pilih akun Google yang sama dengan yang sedang kamu pakai.",
        privacyPolicyLink: "Kebijakan Privasi",
        overlayBlockedTitle: "Izin Diblokir",
        overlayBlockedText: "Sepertinya ada aplikasi lain yang aktif di layarmu sehingga pop-up izin ini tidak dapat berfungsi dengan semestinya. Ini merupakan langkah pengamanan untuk mencegah aplikasi lain mengganggu proses tersebut.\n\nCoba tutup bubble atau widget melayang yang sedang aktif, lalu ketuk ikon lonceng untuk mencoba lagi. Tidak ada yang melayang? Periksa pengaturan aplikasi di HP-mu dan cari aplikasi yang memiliki izin \"tampil di atas aplikasi lain\", lalu matikan jika diperlukan. Masih belum berhasil? Coba restart HP-mu—biasanya cara ini dapat mengatasinya.",
        notifLaterBtn: "Nanti Saja",
        notifAllowBtn: "Izinkan",
        historyEmptyTitle: "Belum Ada Riwayat",
        historyEmptyDesc: "Mainkan kuis pertamamu dan jadilah master bendera!",
        streakLegendary: "Dedikasi legendaris! 🏆",
        streakOnFire: "Kamu sedang on fire! Teruskan!",
        streakWeekly: "Streak satu minggu! Konsistensimu luar biasa!",
        streakBonusSub: "Berlaku untuk semua XP kuis selama streak-mu aktif",
        leaderboardNoData: "Tidak ada data untuk periode ini.",
        leaderboardNoDataSub: "Jadilah yang pertama meraih posisi teratas di papan peringkat!",
        notifGrantedTitle: "Pengingat Flag-X Aktif!",
        notifGrantedBody: "Mantap! Kami akan mengingatkanmu untuk menjaga Streak tetap aktif.",
        notifNotSupported: "Notifikasi tidak didukung di browser ini.",
        notifAlreadyActive: "🔔 Pengingat Streak sudah aktif!",
        notifBlocked: "Notifikasi diblokir. Aktifkan melalui pengaturan browser.",
        switchDiffModalTitle: "Ganti Tingkat Kesulitan?",
        switchDiffModalDesc: "Mengubah tingkat kesulitan di tengah kuis akan mengatur ulang seluruh progres kuis yang sedang berjalan.",
        filterModalTitle: "Filter berdasarkan Mode",
        sortModalTitle: "Urutkan",
        filterAll: "Semua Mode",
        sortNewest: "Terbaru",
        sortHighest: "XP Tertinggi",
        deleteModalTitle: "Hapus Riwayat",
        delete24h: "24 Jam Terakhir",
        delete7d: "7 Hari Terakhir",
        delete30d: "30 Hari Terakhir",
        deleteAll: "Semua Riwayat",
        deleteConfirmTitle: "Hapus Riwayat?",
        confirmDeleteBtn: "Ya, Hapus",
        historyDeleted: "Riwayat dihapus!",
        deleteConfirm24h: "Semua riwayat kuis dalam 24 jam terakhir akan dihapus secara permanen. Tindakan ini tidak dapat dibatalkan.",
        deleteConfirm7d: "Semua riwayat kuis dalam 7 hari terakhir akan dihapus secara permanen. Tindakan ini tidak dapat dibatalkan.",
        deleteConfirm30d: "Semua riwayat kuis dalam 30 hari terakhir akan dihapus secara permanen. Tindakan ini tidak dapat dibatalkan.",
        deleteConfirmAll: "SEMUA riwayat kuismu akan dihapus secara permanen. Tindakan ini tidak dapat dibatalkan.",
        diffDisabledHint: "Tingkat kesulitan terkunci saat Mode Input aktif",
        typeCapitalPlaceholder: "Ketik nama ibu kota...",
        typeSubdivisionPlaceholder: "Ketik nama wilayah...",
        typeOrgPlaceholder: "Ketik nama organisasi...",
        yearInputDisabledHint: "Mode Input tidak tersedia untuk Tebak Tahun",
        inputModeLocked: "Raih Level 10 untuk membuka Mode Input",
        usernamePlaceholder: "Nama kamu...",
        guestName: "Penjelajah Tamu",
        flagOfTheDay: "Bendera Hari Ini",
        loadingLeaderboard: "Memuat Papan Peringkat...",
        generatingFunFact: "Menghasilkan Fakta Menarik...",
        mode_daily_title: "Tantangan Harian",
        mode_daily_desc: "10 soal yang sama untuk semua orang hari ini. Bisakah kamu mengalahkan temanmu?",
        dailyCompleted: "✅ Sudah dimainkan hari ini! Kembali lagi besok.",
        dailyCompletedTitle: "Sampai Jumpa Besok!",
        feedbackModalTitle: "Kirim Masukan",
        feedbackTypeLabel: "Ini tentang apa?",
        feedbackTypeFlag: "Usulkan Bendera",
        feedbackTypeCorrection: "Laporkan Info yang Salah",
        feedbackTypeFeature: "Usulkan Fitur",
        feedbackTypeBug: "Laporkan Bug",
        feedbackEntityLabel: "Negara/Wilayah Terkait (Opsional)",
        feedbackEntityPlaceholder: "cth. Kazakhstan, Tibet...",
        feedbackMessageLabel: "Pesanmu",
        feedbackMessagePlaceholder: "Ceritakan lebih lanjut...",
        feedbackSubmitBtn: "Kirim Masukan",
        feedbackErrorEmpty: "Tulis pesanmu terlebih dahulu.",
        feedbackErrorType: "Pilih kategori terlebih dahulu.",
        feedbackCooldown: "Tunggu sebentar sebelum mengirim lagi.",
        feedbackSending: "Mengirim...",
        feedbackSuccess: "✅ Terima kasih! Masukanmu telah terkirim.",
        feedbackFailed: "Gagal mengirim. Silakan coba lagi.",
        homeHeroTagline: "Pelajari bendera. Taklukkan kuis. Naik ke puncak peringkat.",
        fotdTagline: "Temukan satu bendera baru setiap hari.",
        streakKeepGoing: "Teruskan!",
        leaderboardViewAll: "Lihat Semua",
        reviewSub: "Lihat jawaban yang salah",
        shareScoreSub: "Tantang teman",
        backToQuizModesSub: "Pilih mode",
        backToBookmarksSub: "Kembali ke daftarmu",
        legacyDataRestored: "🎉 Progres lamamu berhasil dipulihkan!",
        quizSetupTitle: "Atur Kuismu",
        setupSkillLabel: "Levelmu",
        skillNewbie: "Baru",
        skillNewbieSub: "Bendera populer · Mudah",
        skillCasual: "Lumayan",
        skillCasualSub: "Semua bendera · Normal",
        skillExpert: "Jago",
        skillExpertSub: "Bendera langka · Sulit",
        setupSkillNoteNewbie: "Hanya negara populer, dengan pilihan acak (bukan bendera yang mirip).",
        setupSkillNoteThin: "Benua ini punya terlalu sedikit bendera populer, jadi semua benderanya dipakai.",
        setupSkillNoteNA: "Kuis ini tidak memakai kumpulan bendera populer. Levelmu hanya menyarankan tingkat kesulitan.",
        setupSkillNoteLocked: "Level dikunci karena kuis Bookmark hanya memakai bendera yang kamu simpan.",
        setupSkillNoteCasual: "Semua bendera dari kumpulan soal, dengan opsi bendera yang mirip.",
        setupSkillNoteExpert: "Sebagian besar bendera yang kurang dikenal, dengan sedikit yang populer. Opsi bendera mirip tetap muncul.",                
        setupSkillNoteBonus: "Jago + Sulit: +{pct}% XP di setiap jawaban benar.",
        setupStartBtn: "Mulai",
        leaderboardInvite: "Ajak temanmu bermain untuk mengisi peringkat!",
        // --- Starter Flags ---
        starterTitle: "Starter Flags",
        starterKicker: "Baru di sini?",
        starterHomeSub: "3 ronde singkat · +100 XP",
        starterHomeSubDone: "Selesai! Ketuk untuk mengulang (tanpa XP)",
        starterDoneBadge: "Selesai",
        starterOfferText: "Sepertinya kamu baru di game ini. Mau belajar beberapa Starter Flags dulu?",
        starterStartBtn: "Ayo belajar!",
        starterSkipToast: "Starter Flags bisa dibuka kapan saja dari Home",
        starterRoundLabel: "Ronde {n}/{total}",
        starterRevealed: "{n}/{total} dibuka",
        starterQuizCta: "Uji aku!",
        starterNice: "Mantap!",
        starterRemember: "Ingat:",
        starterGotIt: "Paham",
        starterDoneTitle: "Kamu Rookie sekarang!",
        starterDoneText: "Kamu mempelajari {total} bendera · {first}/{total} benar di percobaan pertama",
        starterBadgeNote: "Lencana Rookie terbuka",
        starterLevelUp: "Naik level! Lv. {from} → Lv. {to}",
        starterReplayNote: "Latihan ulang: XP-mu sudah pernah diklaim.",
        starterPlayClassic: "Main Classic (Baru)",
        starterBackHome: "Kembali ke Home",
        starterPhaseLearn: "Belajar",
        starterPhaseQuiz: "Kuis",
        starterRevealMore: "Buka {n} lagi",
        starterWrongTitle: "Belum tepat!",
        starterPractice: "Latihan",
        starterDoneSub: "Kamu sudah mengenal {total} bendera pertamamu. Saatnya mengujinya!",
        starterStatFlags: "Bendera",
        starterStatFirst: "Sekali coba",
        starterStatRounds: "Ronde",
        starterCollection: "Bendera barumu",
        starterHomeSubForfeit: "Ketuk untuk latihan (tanpa lencana & XP)",
        starterQuitTitle: "Keluar dari Starter Flags?",
        starterQuitDesc: "Kalau keluar sekarang, progresmu akan hilang dan kamu tidak akan mendapatkan:",
        starterQuitBadge: "Lencana Rookie",
        starterQuitNote: "Starter Flags tetap bisa dimainkan lagi kapan saja, tapi hadiah ini tidak bisa didapatkan lagi.",
        starterQuitStay: "Lanjut main",
        starterQuitLeave: "Tetap keluar",
        // --- Achievements ---
        achievementModalTitle: "Pencapaian Terbuka!",
        achievementsUnlockedMulti: "{n} pencapaian terbuka!",
        achievementModalProgress: "{n}/{total} badge terkumpul",
        achievementLoginToUnlock: "Masuk untuk membuka",
        achievementGuestNote: "Rookie dan Kuis Pertama tersimpan di perangkat ini. Masuk untuk membuka semua badge dan menyimpannya selamanya."
    }
};
// Bagian judul hero di-split manual (bukan lewat data-translate-key) karena kata yang di-highlight
// ("Knowledge" / "Pengetahuan") posisinya beda urutan antar bahasa.
const heroTitleParts = {
    en: { pre: "Test Your Global", accent: "Knowledge", post: "" },
    id: { pre: "Uji", accent: "Pengetahuan", post: " Global Anda" }
};
// ============================================================================
// 5. DATA PROCESSING & UTILITIES
// ============================================================================
const groupDataByCountry = (dataArray) => {
    const grouped = dataArray.reduce((acc, item) => {
        const country = item.country;
        if (!acc[country]) acc[country] = [];
        acc[country].push(item);
        return acc;
    }, {});
    return Object.keys(grouped).sort().reduce((acc, key) => {
        acc[key] = grouped[key];
        return acc;
    }, {});
};
const subdivisionFlags = groupDataByCountry(subdivisions);
const territoryFlags = groupDataByCountry(territories);
const historicalFlagsByCountry = groupDataByCountry(historicalFlags);
const formatXP = (xp) => {
    const num = parseInt(xp) || 0;
    if (num >= 1000000) return (Math.floor(num / 100000) / 10) + 'M';
    if (num >= 100000) return (Math.floor(num / 100) / 10) + 'K';
    return num;
};
// Warna aksen untuk card Quiz Mode & Library Category.
// Beberapa id sengaja berbagi warna yang sama (mis. "continent", "historical")
// karena mewakili pool data yang sama antara Quiz Mode & Library.
const accentColors = {
    // Quiz Modes (quiz-modes-screen)
    classic: '#7B47F5',
    f2n: '#7B47F5',
    n2f: '#F97316',
    tf: '#14B8A6',
    blur: '#6366F1',
    sub: '#D946EF',
    odd: '#0EA5E9',
    continent: '#28a745',
    capital: '#15B4CC',
    year: '#f59e0b',
    time: '#3b82f6',
    survival: '#84CC16',
    combo: '#dc3545',
    // Library Categories (library-categories-screen)
    bookmarks: '#EC41B1',
    official: '#7B47F5',
    subdivisions: '#6366f1',
    territories: '#14b8a6',
    historical: '#f59e0b',
    organizations: '#0ea5e9',
    unofficial: '#dc3545'
};
// Durasi minimum skeleton loading ditampilkan (ms) — Leaderboard, Fun Fact, View Detail.
// Dipakai lewat Promise.all/setTimeout supaya animasi shimmer sempat kelihatan penuh,
// meski data asli (cache/network) sudah siap lebih cepat dari durasi ini.
const SKELETON_MIN_DELAY = 2500;
// Toast Notification — stacked, closable, slides in from the right
const TOAST_MAX_STACK = 3;
function showToast(message, duration = 2500) {
    let container = document.querySelector('.toast-container');
    if (!container) {
        container = document.createElement('div');
        container.className = 'toast-container';
        container.setAttribute('aria-live', 'polite');
        document.body.appendChild(container);
    }
    const visible = container.querySelectorAll('.toast-msg:not(.hide)');
    if (visible.length >= TOAST_MAX_STACK) dismissToast(visible[visible.length - 1]);
    const toast = document.createElement('div');
    toast.className = 'toast-msg';
    toast.setAttribute('role', 'status');
    toast.innerHTML = `
        <span class="toast-msg-text"></span>
        <button class="toast-msg-close" type="button" aria-label="Close"><i class="fa-solid fa-xmark"></i></button>
        <span class="toast-msg-progress"></span>`;
    toast.querySelector('.toast-msg-text').textContent = message;
    toast.querySelector('.toast-msg-progress').style.animationDuration = `${duration}ms`;
    container.prepend(toast);
    void toast.offsetWidth;
    toast.classList.add('show');
    const timer = setTimeout(() => dismissToast(toast), duration);
    toast.querySelector('.toast-msg-close').addEventListener('click', () => {
        clearTimeout(timer);
        dismissToast(toast);
    });
}
function dismissToast(toast) {
    if (!toast || !toast.isConnected || toast.classList.contains('hide')) return;
    toast.classList.remove('show');
    toast.classList.add('hide');
    toast.addEventListener('transitionend', () => toast.remove(), { once: true });
    setTimeout(() => toast.remove(), 500);
}
// Fuzzy Matching
function levenshtein(a, b) {
    const m = a.length, n = b.length;
    const dp = Array.from({ length: m + 1 }, (_, i) => Array.from({ length: n + 1 }, (_, j) => i === 0 ? j : j === 0 ? i : 0));
    for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
            if (a[i - 1] === b[j - 1]) dp[i][j] = dp[i - 1][j - 1];
            else dp[i][j] = 1 + Math.min(dp[i - 1][j - 1], dp[i - 1][j], dp[i][j - 1]);
        }
    }
    return dp[m][n];
}
function fuzzyMatch(input, target) {
    const normalize = (str) => str.trim().toLowerCase()
        .replace(/\bst\.?\b/g, 'saint')
        .replace(/\bsts\.?\b/g, 'saints')
        .replace(/\brep\.?\b/g, 'republic')
        .replace(/\bdem\.?\b/g, 'democratic')
        .replace(/\bisls?\.?\b/g, 'island')
        .replace(/\s+/g, ' ').trim();
    const a = normalize(input);
    const b = normalize(target);
    if (a === b) return true;
    const bSimple = b.replace(/\s*\(.*?\)/g, '').trim();
    if (a === bSimple) return true;
    const threshold = b.length <= 5 ? 1 : 2;
    return levenshtein(a, b) <= threshold || levenshtein(a, bSimple) <= threshold;
}
// ============================================================================
// 6. UI & NAVIGATION LOGIC
// ============================================================================
// Screen penuh milik Starter Flags (fixed, scroll sendiri, nav disembunyikan)
const STARTER_SCREEN_IDS = new Set(['starter-screen', 'starter-result-screen']);
function showScreen(screenId) {
    if (screenId !== 'quiz-screen') clearQuestionTimer();
    if (screenId !== 'quiz-screen' && currentQuiz && currentQuiz.timerId) {
        clearInterval(currentQuiz.timerId);
        currentQuiz.timerId = null;
    }
    const screens = document.querySelectorAll('.screen');
    screens.forEach(s => s.classList.remove('active'));
    const isStarterScreen = STARTER_SCREEN_IDS.has(screenId);
    document.body.classList.toggle('quiz-mode-active', screenId === 'quiz-screen');
    document.body.classList.toggle('starter-open', isStarterScreen);   // kunci scroll body: screen Starter punya scroll sendiri
    
    const target = document.getElementById(screenId);
    if (target) {
        target.classList.add('active');
        window.scrollTo(0, 0);
        document.body.style.paddingBottom = '81px'; 
        
        requestAnimationFrame(() => {
            document.body.style.paddingBottom = '80px';
            window.dispatchEvent(new Event('resize'));
        });
        if (!isStarterScreen) localStorage.setItem('lastActiveScreen', screenId);   // screen Starter tidak dipulihkan saat reload (state-nya hanya di memori)
        if (screenId === 'home-screen') renderHomeQuickExplore();
        else if (screenId === 'quiz-modes-screen') renderQuizModesCarousel();
        
        const bottomNav = document.querySelector('.bottom-nav');
        if (bottomNav) {
            if (screenId === 'quiz-screen' || isStarterScreen) {
                bottomNav.style.display = 'none';
                document.body.classList.add('nav-hidden');
            } else {
                bottomNav.style.display = 'flex';
                document.body.classList.remove('nav-hidden');
            }
        }
        updateNavActiveState(screenId);
        // Reset pencarian Country Selector setiap kali screen ini dibuka
        const selectorSearchInput = target.querySelector('.country-selector-search');
        if (selectorSearchInput) { selectorSearchInput.value = ''; filterCountrySelector(selectorSearchInput); }
    }
}
const NAV_ORDER = ['nav-library', 'nav-quiz', 'nav-home', 'nav-leaderboard', 'nav-history'];
function updateNavActiveState(screenId) {
    document.querySelectorAll('.nav-item, .desktop-nav-item').forEach(item => item.classList.remove('active'));
    let activeId = null;
    if (screenId === 'home-screen') activeId = 'nav-home';
    else if (screenId === 'quiz-modes-screen' || screenId === 'quiz-screen' || screenId === 'continent-clash-screen' || screenId === 'subdivision-clash-screen' || screenId === 'results-screen') activeId = 'nav-quiz';
    else if (screenId === 'library-categories-screen' || screenId === 'library-display-screen' || screenId.includes('library-screen')) activeId = 'nav-library';
    else if (screenId === 'leaderboard-screen') activeId = 'nav-leaderboard';
    else if (screenId === 'history-screen') activeId = 'nav-history';
    if (activeId) {
        document.getElementById(activeId)?.classList.add('active');
        document.getElementById(`desktop-${activeId}`)?.classList.add('active');
        const pill = document.getElementById('nav-pill');
        const idx = NAV_ORDER.indexOf(activeId);
        if (pill && idx !== -1) {
            pill.style.transform = `translateX(${idx * 100}%)`;
            pill.style.opacity = activeId === 'nav-home' ? '0' : '1';
        }
    }
}
// --- DESKTOP SIDEBAR: keep settings-panel in the right host, and keep the
// compact profile card (avatar/name/level/streak/achievements) in sync with
// whatever already drives the mobile header + hamburger drawer. ---
function relocateSettingsPanel() {
    const settingsPanel = document.getElementById('settings-panel');
    const desktopSlot = document.getElementById('desktop-settings-modal-slot');
    const mobileHost = document.querySelector('#hamburger-drawer .side-drawer-panel');
    const contactPanel = document.getElementById('contact-panel');
    if (!settingsPanel || !desktopSlot || !mobileHost) return;
    const isDesktop = window.matchMedia('(min-width: 1024px)').matches;
    if (isDesktop && settingsPanel.parentElement !== desktopSlot) desktopSlot.appendChild(settingsPanel);
    else if (!isDesktop && settingsPanel.parentElement !== mobileHost) mobileHost.insertBefore(settingsPanel, contactPanel || null);
}
function toggleDesktopSidebarCollapse() {
    const collapsed = document.body.classList.toggle('sidebar-collapsed');
    localStorage.setItem('flagx-sidebar-collapsed', collapsed ? 'true' : 'false');
}
function syncDesktopProfileCard() {
    const nameEl = document.getElementById('desktop-header-profile-name');
    if (!nameEl) return;
    const imgEl = document.getElementById('desktop-header-profile-img');
    const iconEl = document.getElementById('desktop-header-profile-icon');
    const achvBadge = document.getElementById('desktop-header-profile-achv-badge');
    if (isRealUser(auth.currentUser)) {
        const shownName = document.getElementById('profile-name')?.textContent;
        nameEl.textContent = (shownName && shownName !== 'User' && shownName !== 'Guest') ? shownName : (auth.currentUser.displayName || 'User');
        const photo = auth.currentUser.photoURL || localStorage.getItem('cachedProfilePic');
        if (photo) { if (imgEl) { imgEl.src = photo; imgEl.classList.remove('hidden'); } if (iconEl) iconEl.classList.add('hidden'); }
    } else {
        nameEl.textContent = (translations[settings.language] && translations[settings.language].guestName) || 'Guest Explorer';
        if (imgEl) { imgEl.classList.add('hidden'); imgEl.src = ''; }
        if (iconEl) iconEl.classList.remove('hidden');
    }
    if (achvBadge && typeof ACHIEVEMENTS !== 'undefined') {
        const unlocked = getUnlockedAchievementCount();
        if (unlocked > 0) { achvBadge.textContent = unlocked; achvBadge.classList.remove('hidden'); }
        else achvBadge.classList.add('hidden');
    }
    const xpValueEl = document.getElementById('desktop-header-xp-value');
    const levelBadgeEl = document.getElementById('desktop-header-level-badge');
    const desktopXpBar = document.getElementById('desktop-header-xp-progress-bar');
    if (xpValueEl || levelBadgeEl || desktopXpBar) {
        const xp = parseInt(localStorage.getItem('flagx-totalscore') || 0);
        const { level, percentage } = getLevelProgress(xp);
        if (xpValueEl) xpValueEl.textContent = formatXP(xp);
        if (levelBadgeEl) levelBadgeEl.textContent = `Lv. ${level}`;
        if (desktopXpBar) desktopXpBar.style.width = `${percentage}%`;
    }
}
function closeAllPanels() {
    const panels = ['hamburger-drawer', 'disclaimer-panel', 'level-info-panel'];
    panels.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.classList.remove('active', 'closing');
    });
}
// Kunci scroll body hanya dilepas bila tidak ada overlay lain yang masih terbuka
function syncModalOpen() {
    document.body.classList.toggle('modal-open', !!document.querySelector('.bottom-sheet-overlay.active:not(.closing), .modal.active'));
}
function closeSheet(overlay) {
    if (!overlay || !overlay.classList.contains('active') || overlay.classList.contains('closing')) return;
    overlay.classList.add('closing');
    const panel = overlay.querySelector('.side-drawer-panel, .bottom-sheet-panel');
    const finish = () => {
        overlay.classList.remove('active', 'closing');
        syncModalOpen();
        if (['library-quick-sheet', 'detail-modal', 'gemini-modal'].includes(overlay.id)) {
            releaseActiveLibCardIfAllClosed();
        }
    };
    if (panel) panel.addEventListener('animationend', finish, { once: true });
    else setTimeout(finish, 300);
}
function openLevelInfo(e) {
    if (e) e.stopPropagation(); 
    const levelPanel = document.getElementById('level-info-panel');
    if (levelPanel.classList.contains('active')) { closeSheet(levelPanel); return; }
    closeAllPanels();
    levelPanel.classList.add('active');
    document.body.classList.add('modal-open');
}
// Notification Bell
function updateNotificationBellUI() {
    const isGranted = 'Notification' in window && Notification.permission === 'granted';
    const dot = document.getElementById('notif-bell-dot');
    if (dot) dot.classList.toggle('hidden', isGranted);
    const desktopDot = document.getElementById('desktop-header-notif-dot');
    if (desktopDot) desktopDot.classList.toggle('hidden', isGranted);
}
function handleNotificationBellClick() {
    const lang = settings.language;
    if (!('Notification' in window)) {
        showToast(translations[lang].notifNotSupported);
        return;
    }
    if (Notification.permission === 'granted') {
        showToast(translations[lang].notifAlreadyActive);
        registerFcmToken(); // pastikan token tetap ke-sync walau izinnya granted dari luar app (mis. lewat ikon 🔕 Chrome)
        return;
    }
    if (Notification.permission === 'denied') {
        showToast(translations[lang].notifBlocked);
        return;
    }
    requestNotificationPermission();
}
// ============================================================================
// 7. LEVELING & XP SYSTEM
// ============================================================================
// XP kumulatif untuk mencapai Lv 1-10 (indeks = level - 1)
const EARLY_LEVEL_XP = [0, 100, 300, 600, 1000, 1500, 2100, 2800, 3600, 4500];
const EARLY_LEVEL_CAP_XP = 4500;
const earlyLevelIndex = (xp) => {
    let i = EARLY_LEVEL_XP.length - 2; // xp < 4500 -> paling tinggi Lv 9
    while (i > 0 && EARLY_LEVEL_XP[i] > xp) i--;
    return i;
};

function getLevelProgress(xp) {
    let level = 1, currentXPInLevel = 0, nextLevelXPThreshold = 100;
    if (xp < 4500) {
        const i = earlyLevelIndex(xp);
        level = i + 1;
        currentXPInLevel = xp - EARLY_LEVEL_XP[i];
        nextLevelXPThreshold = EARLY_LEVEL_XP[i + 1] - EARLY_LEVEL_XP[i];
    }
    else if (xp < 5000)   { level = 10; currentXPInLevel = xp - 4500; nextLevelXPThreshold = 500; }
    else if (xp < 20000)  { level = 11 + Math.floor((xp - 5000) / 1000);  currentXPInLevel = (xp - 5000) % 1000;  nextLevelXPThreshold = 1000; }
    else if (xp < 57500)  { level = 26 + Math.floor((xp - 20000) / 2500); currentXPInLevel = (xp - 20000) % 2500; nextLevelXPThreshold = 2500; }
    else if (xp < 102500) { level = 41 + Math.floor((xp - 57500) / 5000); currentXPInLevel = (xp - 57500) % 5000; nextLevelXPThreshold = 5000; }
    else { level = 50; currentXPInLevel = 1; nextLevelXPThreshold = 1; }
    const percentage = level >= 50 ? 100 : (currentXPInLevel / nextLevelXPThreshold) * 100;
    return { level, currentXPInLevel, nextLevelXPThreshold, percentage };
}

// Satu sumber kebenaran: tidak ada lagi rumus kembar yang bisa tidak sinkron
function calculateLevel(xp) { return getLevelProgress(xp).level; }
    
function updateLevelUI(xp) {
    const { level, currentXPInLevel, nextLevelXPThreshold, percentage } = getLevelProgress(xp);
    const progressBar = document.getElementById('level-progress-bar');
    const progressCurrentEl = document.getElementById('level-progress-current');
    const progressSuffixEl = document.getElementById('level-progress-suffix');
    const percentageText = document.getElementById('level-percentage');
    const levelBadge = document.getElementById('level-badge'); 
    const headerXpBar = document.getElementById('header-xp-progress-bar');
    if (progressBar) progressBar.style.width = `${percentage}%`;
    if (headerXpBar) headerXpBar.style.width = `${percentage}%`;
    if (level >= 50) {
        if (progressCurrentEl) progressCurrentEl.textContent = translations[settings.language].maxLevelReached;
        if (progressSuffixEl) progressSuffixEl.textContent = '';
    } else {
        if (progressCurrentEl) progressCurrentEl.textContent = currentXPInLevel.toLocaleString();
        if (progressSuffixEl) progressSuffixEl.textContent = ` / ${nextLevelXPThreshold.toLocaleString()} XP`;
    }
    if (percentageText) percentageText.textContent = `${Math.floor(percentage)}%`;
    if (levelBadge) levelBadge.textContent = `Lv. ${level}`;    
}
function loadTotalScore() {
    const xp = parseInt(localStorage.getItem('flagx-totalscore') || 0);
    if (totalscoreValueEl) totalscoreValueEl.textContent = formatXP(xp);
    updateLevelUI(xp);
    syncDesktopProfileCard();
}
async function addToTotalScore(scoreFromQuiz) {
    const currentTotal = parseInt(localStorage.getItem('flagx-totalscore') || 0);
    const newTotal = currentTotal + scoreFromQuiz;
    localStorage.setItem('flagx-totalscore', newTotal);
    if (totalscoreValueEl) totalscoreValueEl.textContent = formatXP(newTotal);
    
    updateLevelUI(newTotal); 
    syncDesktopProfileCard();
    if (isRealUser(auth.currentUser)) {
        try {
            const userRef = doc(db, "users", auth.currentUser.uid);
            const now = new Date();
            const monday = new Date(now);
            monday.setDate(now.getDate() - ((now.getDay() + 6) % 7));
            monday.setHours(0, 0, 0, 0);
            const weekStartISO = monday.toISOString();
            const userSnap = await getDoc(userRef);
            const userData = userSnap.exists() ? userSnap.data() : {};
            let weeklyScore = userData.weeklyScore || 0;
            if (!userData.weekStart || userData.weekStart !== weekStartISO) {
                weeklyScore = 0;
            }
            weeklyScore += scoreFromQuiz;
            await setDoc(userRef, { 
                totalScore: newTotal,
                weeklyScore,
                weekStart: weekStartISO,
                lastActive: new Date()
            }, { merge: true });
        } catch (e) {
            console.error("Failed to sync score:", e);
        }
    }
}
// ============================================================================
// 8. USER, AUTHENTICATION & PROFILE
// ============================================================================
// Guest (anonymous) dapat uid asli di background biar FCM token bisa disimpan,
// TAPI gak boleh dianggap "logged in" untuk hal lain (sync skor/streak, tampilan
// profil). isRealUser() jadi gerbang buat semua itu — cuma
// requestNotificationPermission() yang sengaja tetap pakai auth.currentUser polos.
function isRealUser(user) {
    return !!(user && !user.isAnonymous);
}
const handleLogin = async (e) => {
    if (e) { e.preventDefault(); e.stopPropagation(); }
    if (!auth) {
        showToast(translations[settings.language].toastLoginFailed);
        return;
    }
    try {
        await signInWithPopup(auth, googleProvider);
        showToast(translations[settings.language].toastLoginSuccess);
        // Selalu balik ke home-screen abis login berhasil (baik dari hamburger
        // drawer maupun leaderboard) — biar gak ada panel yang nampilin data
        // basi (rank, member since, dll) dari sebelum login.
        closeAllPanels();
        stopLeaderboardCountdown();
        showScreen('home-screen');
    } catch (error) {
        console.error("Login Error:", error);
        if (profilePanel) profilePanel.classList.remove('active');
        if (error.code !== 'auth/popup-closed-by-user') {
            showToast(translations[settings.language].toastLoginFailed + ": " + error.message);
        }
    }
};
let _confirmActionCallback = null;
function openConfirmActionModal({ icon, title, desc, confirmLabel, onConfirm }) {
    const modal = document.getElementById('confirm-action-modal');
    if (!modal) return;
    closeAllPanels();
    document.getElementById('confirm-action-icon').className = `fa-solid ${icon} text-xl`;
    document.getElementById('confirm-action-title').textContent = title;
    document.getElementById('confirm-action-desc').textContent = desc;
    document.getElementById('confirm-action-yes-btn').textContent = confirmLabel;
    _confirmActionCallback = onConfirm;
    modal.classList.add('active');
    document.body.classList.add('modal-open');
}
const handleLogout = async () => {
    try {
        await signOut(auth);
        localStorage.removeItem('flagx-totalscore');
        // flagx-achievements sengaja TIDAK dihapus: badge yang sudah didapat tetap tampil setelah logout 
        window.location.reload();
    } catch (error) {
        console.error("Logout Error:", error);
        alert("Logout failed, please try again.");
    }
};
const DELETABLE_LOCAL_KEYS = ['flagx-totalscore', 'flagx-streak', 'flagx-last-played', 'flagx-beststreak', 'flagx-totalquizzes', 'flagx-lifetimecorrect', 'flagx-lifetimeattempted', 'flagx-perfectquizzes', 'flagx-achievements', 'flagx-last-uid', 'flagx-starter-done', 'flagx-starter-offered', 'flagx-starter-forfeit', 'flagx-daily-date', 'cachedProfilePic'];
const handleDeleteAccount = async () => {
    const lang = settings.language;
    const user = auth && auth.currentUser;
    if (!isRealUser(user)) return;
    try {
        await reauthenticateWithPopup(user, googleProvider);   // Firebase mewajibkan login ulang sebelum akun dihapus
        const uid = user.uid;
        await deleteDoc(doc(db, "users_private", uid));
        await deleteDoc(doc(db, "users", uid));
        await deleteUser(user);
        DELETABLE_LOCAL_KEYS.forEach(k => localStorage.removeItem(k));
        showToast(translations[lang].accountDeleted);
        setTimeout(() => window.location.reload(), 1200);
    } catch (error) {
        console.error("Delete account error:", error);
        if (error.code === 'auth/popup-closed-by-user' || error.code === 'auth/cancelled-popup-request') return;
        showToast(error.code === 'auth/user-mismatch' ? translations[lang].deleteAccountMismatch : translations[lang].deleteAccountFailed);
    }
};
const syncScoreToCloud = async (user) => {
    const lastUid = localStorage.getItem('flagx-last-uid');
    const isAccountSwitch = !!(lastUid && lastUid !== user.uid);
    const localScore = parseInt(localStorage.getItem('flagx-totalscore') || 0);
    const localStreakBefore = parseInt(localStorage.getItem('flagx-streak') || 0);
    const localTotalQuizzes = parseInt(localStorage.getItem('flagx-totalquizzes') || 0);
    const localLifetimeCorrect = parseInt(localStorage.getItem('flagx-lifetimecorrect') || 0);
    const localLifetimeAttempted = parseInt(localStorage.getItem('flagx-lifetimeattempted') || 0);
    const localPerfect = parseInt(localStorage.getItem('flagx-perfectquizzes') || 0);
    const localAchievements = loadAchievements();
    const userRef = doc(db, "users", user.uid);
    const userSnap = await getDoc(userRef);
    let finalScore, finalStreak, finalTotalQuizzes, finalLifetimeCorrect, finalLifetimeAttempted, finalPerfect, finalAchievements;
    let username = user.displayName;
    if (userSnap.exists()) {
        const data = userSnap.data();
        username = data.username || user.displayName;
        if (isAccountSwitch) {
            finalScore = data.totalScore || 0;
            finalStreak = data.streak || 0;
            finalTotalQuizzes = data.totalQuizzes || 0;
            finalLifetimeCorrect = data.lifetimeCorrect || 0;
            finalLifetimeAttempted = data.lifetimeAttempted || 0;
            finalPerfect = data.perfectQuizzes || 0;
            finalAchievements = { ...(data.achievements || {}) };   // ganti akun: HANYA data akun tujuan, badge akun lama tidak ikut
        } else {
            finalScore = Math.max(localScore, data.totalScore || 0);
            finalStreak = localStreakBefore;
            finalTotalQuizzes = Math.max(localTotalQuizzes, data.totalQuizzes || 0);
            finalLifetimeCorrect = Math.max(localLifetimeCorrect, data.lifetimeCorrect || 0);
            finalLifetimeAttempted = Math.max(localLifetimeAttempted, data.lifetimeAttempted || 0);
            finalPerfect = Math.max(localPerfect, data.perfectQuizzes || 0);
            finalAchievements = mergeAchievementMaps(localAchievements, data.achievements);   // badge guest dipindahkan ke akun
        }
    } else {
        finalScore = isAccountSwitch ? 0 : localScore;
        finalStreak = isAccountSwitch ? 0 : localStreakBefore;
        finalTotalQuizzes = isAccountSwitch ? 0 : localTotalQuizzes;
        finalLifetimeCorrect = isAccountSwitch ? 0 : localLifetimeCorrect;
        finalLifetimeAttempted = isAccountSwitch ? 0 : localLifetimeAttempted;
        finalPerfect = isAccountSwitch ? 0 : localPerfect;
        finalAchievements = isAccountSwitch ? {} : { ...localAchievements };
    }
    localStorage.setItem('flagx-totalscore', finalScore);
    localStorage.setItem('flagx-streak', finalStreak);
    localStorage.setItem('flagx-totalquizzes', finalTotalQuizzes);
    localStorage.setItem('flagx-lifetimecorrect', finalLifetimeCorrect);
    localStorage.setItem('flagx-lifetimeattempted', finalLifetimeAttempted);
    localStorage.setItem('flagx-perfectquizzes', finalPerfect);
    saveAchievements(finalAchievements);
    // Rookie tersimpan di akun -> perangkat baru tidak bisa klaim +100 XP Starter Flags lagi
    if (finalAchievements.rookie) localStorage.setItem('flagx-starter-done', '1');
    else if (isAccountSwitch) localStorage.removeItem('flagx-starter-done');
    if (isAccountSwitch) localStorage.removeItem('flagx-starter-forfeit');
    localStorage.setItem('flagx-last-uid', user.uid);
    if (totalscoreValueEl) totalscoreValueEl.textContent = formatXP(finalScore);
    updateLevelUI(finalScore);
    await setDoc(userRef, {
        username: username,
        photoURL: user.photoURL,
        totalScore: finalScore,
        lastActive: new Date(),
        streak: finalStreak,
        totalQuizzes: finalTotalQuizzes,
        lifetimeCorrect: finalLifetimeCorrect,
        lifetimeAttempted: finalLifetimeAttempted,
        perfectQuizzes: finalPerfect,
        achievements: finalAchievements
    }, { merge: true });
    return { username };
};

function updateProfileUI(user, customName = null) {
    const loggedOutView = document.getElementById('auth-logged-out');
    const loggedInView  = document.getElementById('auth-logged-in');
    const userPhotoPojok   = document.getElementById('user-photo');
    const userIconDefault  = document.getElementById('user-icon-default');
    const userPhotoPanel   = document.getElementById('user-panel-img');
    const profileNameDisplay = document.getElementById('profile-name');
    if (user) {
        if (loggedOutView) loggedOutView.classList.add('hidden');
        document.getElementById('auth-guest-achievements')?.classList.add('hidden');
        if (loggedInView)  loggedInView.classList.remove('hidden');
        const finalName = customName || user.displayName || 'User';
        if (usernameInput) {
            usernameInput.value = finalName;
            usernameInput.dispatchEvent(new Event('input')); 
        }
        if (profileNameDisplay) profileNameDisplay.textContent = finalName;
        if (user.photoURL) {
            if (userPhotoPojok) { userPhotoPojok.src = user.photoURL; userPhotoPojok.classList.remove('hidden'); }
            if (userIconDefault) userIconDefault.classList.add('hidden');
            if (userPhotoPanel)  userPhotoPanel.src = user.photoURL;
        }
    } else {
        if (loggedOutView) loggedOutView.classList.remove('hidden');
        document.getElementById('auth-guest-achievements')?.classList.remove('hidden');
        if (loggedInView)  loggedInView.classList.add('hidden');
        if (userPhotoPojok) { userPhotoPojok.classList.add('hidden'); userPhotoPojok.src = ''; }
        if (userIconDefault) userIconDefault.classList.remove('hidden');
        if (usernameInput)   usernameInput.value = '';
        if (profileNameDisplay) profileNameDisplay.textContent = 'Guest';
    }
    syncDesktopProfileCard();
}
function formatMemberSince(creationTime, lang) {
    if (!creationTime) return '';
    const date = new Date(creationTime);
    if (isNaN(date.getTime())) return '';
    const locale = lang === 'en' ? 'en-US' : 'id-ID';
    const formatted = date.toLocaleDateString(locale, { month: 'long', year: 'numeric' });
    return (translations[lang].profileMemberSince || 'Member since {date}').replace('{date}', formatted);
}
function getProfileMotivationText(lifetimeAttempted, accuracy, lang) {
    const t = translations[lang];
    if (lifetimeAttempted <= 0) return t.profileMotivationNew || 'Keep learning!';
    if (accuracy >= 90) return t.profileMotivationExcellent || "Excellent! You're a flag master!";
    if (accuracy >= 70) return t.profileMotivationGreat || 'Great work! Keep it up!';
    if (accuracy >= 50) return t.profileMotivationGood || 'Good effort! Practice more!';
    return t.profileMotivationPractice || 'Keep practicing!';
}
async function fetchUserRank(userXP, isRetry = false) {
    if (!db) return null;
    try {
        const higherQuery = query(collection(db, "users"), where("totalScore", ">", userXP));
        const snap = await getCountFromServer(higherQuery);
        return snap.data().count + 1;
    } catch (e) {
        console.error("Rank fetch error:", e);
        if (!isRetry) {
            await new Promise(r => setTimeout(r, 1000));
            return fetchUserRank(userXP, true);
        }
        return null;
    }
}
if (auth) {
    onAuthStateChanged(auth, async (user) => {
        markAppLoadingStep('auth');
        const loginBtn = document.getElementById('login-btn');
        const logoutBtn = document.getElementById('logout-btn');
        const leaderboardScreen = document.getElementById('leaderboard-screen');
        const isLeaderboardActive = leaderboardScreen && leaderboardScreen.classList.contains('active');
        const shouldLoadLeaderboard = isLeaderboardActive && !leaderboardBootHandled;
        leaderboardBootHandled = false;
        // Belum ada sesi sama sekali → sign-in anonim biar guest dapet uid stabil
        // (dipakai CUMA buat simpan FCM token). Ini bakal trigger onAuthStateChanged
        // lagi dengan user anonim barunya, jadi cukup berhenti di sini dulu.
        if (!user) {
            try { await signInAnonymously(auth); } catch (e) { console.error("Anonymous sign-in failed:", e); }
            localStorage.removeItem('cachedProfilePic');
            updateProfileUI(null);
            if (loginBtn) loginBtn.classList.remove('hidden');
            if (logoutBtn) logoutBtn.classList.add('hidden');
            if (shouldLoadLeaderboard) loadLeaderboard();            
            return;
        }
        if (user.isAnonymous) {
            // Guest dengan uid background — tampilan & perilaku persis kayak
            // logged-out. Gak pernah sync skor/streak/quiz stats ke Firestore.
            // Uid ini cuma kepake kalau/pas mereka enable notifikasi.
            localStorage.removeItem('cachedProfilePic');
            updateProfileUI(null);
            if (loginBtn) loginBtn.classList.remove('hidden');
            if (logoutBtn) logoutBtn.classList.add('hidden');
            if (shouldLoadLeaderboard) loadLeaderboard();            
            return;
        }
        // Admin-only Eruda dev console        
        const ADMIN_UID = 'd06CnCTw9zQ0kFvh8PVKfRe6liX2';
        if (user.uid === ADMIN_UID && !window.eruda) {
            const s = document.createElement('script');
            s.src = 'https://cdn.jsdelivr.net/npm/eruda';
            s.onload = () => eruda.init();
            document.head.appendChild(s);
        }
        let nameToDisplay = user.displayName;
        if (user.photoURL) localStorage.setItem('cachedProfilePic', user.photoURL);
        
        try {
            const userDoc = await getDoc(doc(db, "users", user.uid));
            if (userDoc.exists()) {
                const userData = userDoc.data();
                if (userData.username) nameToDisplay = userData.username;
                const userXP = userData.totalScore || 0;
                updateLevelUI(userXP); 
            }
        } catch (err) { console.error(err); }
        updateProfileUI(user, nameToDisplay);
        await syncScoreToCloud(user);
        evaluateAchievements();   // badge non-guest yang statnya sudah terpenuhi (hasil merge) langsung terbuka      
        
        if (loginBtn) loginBtn.classList.add('hidden');
        if (logoutBtn) logoutBtn.classList.remove('hidden');
        if (shouldLoadLeaderboard) loadLeaderboard();         
    });
}
// ============================================================================
// 9. SETTINGS & LANGUAGE
// ============================================================================
function loadSettings() {
    let savedSettings = null;
    try {
        const raw = localStorage.getItem('flagx-settings');
        if (raw) savedSettings = JSON.parse(raw);
    } catch (e) {
        console.warn('Settings corrupt, using defaults:', e);
        localStorage.removeItem('flagx-settings'); // bersihkan data corrupt
    }
    if (savedSettings) {
        settings = { ...settings, ...savedSettings };
        // Pemain lama (belum punya "skill") tetap Lumayan supaya perilaku kuisnya tidak berubah
        if (!SKILL_PROFILES[settings.skill]) settings.skill = 'casual';
    } else {
        // Pemain baru: mulai dari yang paling ramah (Baru + Easy). Bisa diubah di sheet sebelum kuis.
        settings.skill = 'newbie';
        settings.difficulty = 2;
    }
    if (!DIFFICULTY_LEVELS.includes(settings.difficulty)) settings.difficulty = 4;
    // Input Mode baru terbuka di Level 10 (dicek lagi saat sheet dibuka)
    if (calculateLevel(parseInt(localStorage.getItem('flagx-totalscore') || 0)) < 10) settings.typeNameMode = false;

    document.querySelector(`input[name="language"][value="${settings.language}"]`)?.setAttribute('checked', true);
    setLanguage(settings.language);

    const soundTrack = document.getElementById('sound-toggle-track');
    const soundThumb = document.getElementById('sound-toggle-thumb');
    if (soundTrack && soundThumb) {
        const isOn = settings.soundEnabled !== false;
        if (isOn) {
            soundTrack.classList.add('bg-[var(--primary-color)]');
            soundTrack.classList.remove('bg-[var(--secondary-color)]');
            soundThumb.style.transform = 'translateX(16px)';
            soundThumb.style.backgroundColor = '#ffffff';
        } else {
            soundTrack.classList.remove('bg-[var(--primary-color)]');
            soundTrack.classList.add('bg-[var(--secondary-color)]');
            soundThumb.style.transform = 'translateX(0)';
            soundThumb.style.backgroundColor = '';
        }
    }
    updateCustomRadioUI();
}
function setLanguage(lang) {
    if (!translations[lang]) lang = 'en';
    settings.language = lang;
    localStorage.setItem('flagx-settings', JSON.stringify(settings));
    document.querySelectorAll('[data-translate-key]').forEach(el => {
        const key = el.dataset.translateKey;
        if (translations[lang][key]) {
            if ((el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && el.placeholder) el.placeholder = translations[lang][key];
            else if (el.dataset.count !== undefined) el.textContent = `${translations[lang][key]} (${el.dataset.count})`;
            else el.textContent = translations[lang][key];
        }
    });
    const heroParts = heroTitleParts[lang] || heroTitleParts.en;
    const heroPreEl = document.getElementById('hero-title-pre');
    const heroAccentEl = document.getElementById('hero-title-accent');
    const heroPostEl = document.getElementById('hero-title-post');
    if (heroPreEl) heroPreEl.textContent = heroParts.pre;
    if (heroAccentEl) heroAccentEl.textContent = heroParts.accent;
    if (heroPostEl) heroPostEl.textContent = heroParts.post;
    renderQuizModes();
    renderLibraryCategories();
    renderHomeQuickExplore();
    renderQuizHistory();
    initDailyChallengeBanner();
    renderSelectorScreen('continent-clash-screen', Object.keys(continentFlags).sort(), (continent) => requestStartQuiz('continent', continent, { reverse: pendingQuizReverse }));
    renderShowdownSelector();
    renderSelectorScreen('continent-library-screen', Object.keys(continentFlags).sort(), (continent) => showLibrary('continent', continent));
    renderSelectorScreen('subdivision-library-screen', Object.keys(subdivisionFlags).sort(), (country) => openAdminLevelSheet(country));
    renderSelectorScreen('territory-library-screen', Object.keys(territoryFlags).sort(), (country) => showLibrary('territories', country));
    renderSelectorScreen('historical-library-screen', Object.keys(historicalFlagsByCountry).sort(), (country) => showLibrary('historical', country));
    applyCountrySelectionNotes();
    
    const quizPromptEl = document.getElementById('quiz-prompt');
    if (quizPromptEl && quizPromptEl.dataset.translateKey) {
        const key = quizPromptEl.dataset.translateKey;
        let text = translations[settings.language][key];
        if (text && text.includes('{countryName}') && quizPromptEl.dataset.countryName) {
            text = text.replace('{countryName}', quizPromptEl.dataset.countryName);
        }
        quizPromptEl.textContent = text;
    }
}
function updateCustomRadioUI() {
    ['en', 'id'].forEach(val => {
        const card = document.getElementById(`lang-card-${val}`);
        if (card) card.classList.toggle('active', settings.language === val);
    });
}
function toggleSound() {
    settings.soundEnabled = !settings.soundEnabled;
    localStorage.setItem('flagx-settings', JSON.stringify(settings));
    const track = document.getElementById('sound-toggle-track');
    const thumb = document.getElementById('sound-toggle-thumb');
    if (settings.soundEnabled) {
        track.classList.add('bg-[var(--primary-color)]'); track.classList.remove('bg-[var(--secondary-color)]');
        thumb.style.transform = 'translateX(16px)'; thumb.style.backgroundColor = '#ffffff'; 
    } else {
        track.classList.remove('bg-[var(--primary-color)]'); track.classList.add('bg-[var(--secondary-color)]');
        thumb.style.transform = 'translateX(0)'; thumb.style.backgroundColor = ''; 
    }
}
// 10. LEADERBOARD SYSTEM
// ============================================================================
// Escape karakter HTML biar username user (yang bisa diisi bebas) gak bisa
// nyuntik tag/script pas dirender pakai innerHTML di leaderboard.
function escapeHTML(str) {
    return String(str).replace(/[&<>"']/g, (ch) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
}
// SESUDAH
function renderLeaderboardSkeleton(count = 7) {
    const podiumEl = document.getElementById('leaderboard-podium');
    if (podiumEl) {
        podiumEl.innerHTML = `
            <div class="flex items-end justify-center gap-3 sm:gap-5 px-2 mb-2">
                <div class="flex flex-col items-center w-20 order-1"><div class="skeleton-block w-16 h-16 rounded-full mb-2"></div><div class="skeleton-block h-3 w-14 rounded-full mb-1"></div><div class="skeleton-block h-2.5 w-10 rounded-full mb-2"></div><div class="skeleton-block w-full h-16 rounded-t-lg"></div></div>
                <div class="flex flex-col items-center w-24 order-2"><div class="skeleton-block w-20 h-20 rounded-full mb-2"></div><div class="skeleton-block h-3 w-16 rounded-full mb-1"></div><div class="skeleton-block h-2.5 w-12 rounded-full mb-2"></div><div class="skeleton-block w-full h-24 rounded-t-lg"></div></div>
                <div class="flex flex-col items-center w-20 order-3"><div class="skeleton-block w-16 h-16 rounded-full mb-2"></div><div class="skeleton-block h-3 w-14 rounded-full mb-1"></div><div class="skeleton-block h-2.5 w-10 rounded-full mb-2"></div><div class="skeleton-block w-full h-11 rounded-t-lg"></div></div>
            </div>`;
    }
    let rows = '';
    for (let i = 0; i < count; i++) {
        rows += `<div class="flex items-center gap-2.5 p-2.5 mb-2 rounded-xl bg-[var(--card-bg-color)] border border-[var(--card-border-color)]">
            <div class="skeleton-block w-4 h-3.5 rounded flex-shrink-0"></div>
            <div class="skeleton-block w-8 h-8 rounded-full flex-shrink-0"></div>
            <div class="flex-1 min-w-0"><div class="skeleton-block h-3.5 w-24 rounded-full mb-1.5"></div><div class="skeleton-block h-2.5 w-16 rounded-full"></div></div>
            <div class="skeleton-block h-4 w-12 rounded-full flex-shrink-0"></div>
        </div>`;
    }
    return `<div class="p-1 pb-2">${rows}</div>`;
}
function renderLeaderboardPodium(topThree, tab) {
    const podiumEl = document.getElementById('leaderboard-podium');
    if (!topThree.length) { if (podiumEl) podiumEl.innerHTML = ''; return ''; }
    const TIER = {
        1: { order: 'order-2', avatar: 'w-20 h-20', standH: 'h-24', ring: 'ring-yellow-400', standBg: 'from-yellow-400 to-yellow-600', textColor: 'text-yellow-400', glow: 'shadow-[0_0_16px_rgba(250,204,21,0.45)]' },
        2: { order: 'order-1', avatar: 'w-16 h-16', standH: 'h-16', ring: 'ring-gray-300', standBg: 'from-gray-300 to-gray-500', textColor: 'text-gray-300', glow: 'shadow-[0_0_10px_rgba(209,213,219,0.35)]' },
        3: { order: 'order-3', avatar: 'w-16 h-16', standH: 'h-11', ring: 'ring-amber-600', standBg: 'from-amber-500 to-amber-700', textColor: 'text-amber-600', glow: 'shadow-[0_0_10px_rgba(217,119,6,0.35)]' }
    };
    const hiddenCls = 'opacity-0 translate-y-6 scale-90';
    const isStreak = leaderboardSortMode === 'streak';
    let html = '<div class="flex items-end justify-center gap-3 sm:gap-5 px-2">';
    for (let i = 0; i < 3; i++) {
    const rank = i + 1;
    const t = TIER[rank];
    const d = topThree[i];
    if (!d) {
        html += `
            <div class="lb-podium-col flex flex-col items-center flex-shrink-0 w-20 sm:w-24 ${t.order} ${hiddenCls} transition-all duration-500 motion-reduce:transition-none motion-reduce:opacity-100 motion-reduce:translate-y-0 motion-reduce:scale-100" data-rank="${rank}">
                <div class="relative mb-2">
                    <div class="${t.avatar} rounded-full flex items-center justify-center ring-4 ${t.ring} opacity-40" style="background: var(--secondary-color);">
                        <i class="fa-solid fa-user text-subtle text-lg"></i>
                    </div>
                    <div class="absolute -bottom-1 -right-1 w-6 h-6 rounded-full bg-[var(--card-bg-color)] border-2 border-[var(--card-border-color)] flex items-center justify-center text-xs font-black ${t.textColor}">${rank}</div>
                </div>
                <p class="font-bold text-xs sm:text-sm text-center leading-[1.15] min-h-[2.3em] px-0.5 text-subtle">—</p>
                <p class="flex items-center justify-center gap-1 text-[11px] font-semibold mb-2 text-subtle">—</p>
                <div class="w-full ${t.standH} rounded-t-lg bg-gradient-to-t ${t.standBg} shadow-inner opacity-30"></div>
            </div>`;
        continue;
    }
    const isMe = auth && auth.currentUser && auth.currentUser.uid === d.id;
    const displayName = d.username || 'User' + Math.floor(1000 + Math.random() * 9000);
        const valDisplay = isStreak
            ? (d.streak || 0) + (settings.language === 'id' ? ' hari' : ' days')
            : formatXP(tab === 'thisweek' ? (d.weeklyScore || 0) : (d.totalScore || 0));
        const valGradient = isStreak ? 'from-orange-400 to-amber-500' : 'from-[var(--primary-color)] to-[#a78bfa]';
        const ringClass = t.ring;
        const glowClass = t.glow;
        html += `
            <div class="lb-podium-col flex flex-col items-center flex-shrink-0 w-20 sm:w-24 ${t.order} ${hiddenCls} transition-all duration-500 motion-reduce:transition-none motion-reduce:opacity-100 motion-reduce:translate-y-0 motion-reduce:scale-100" data-rank="${rank}">
                <div class="relative mb-2">
                    ${rank === 1 ? `<i class="lb-podium-crown fa-solid fa-crown text-2xl text-yellow-400 absolute -top-6 left-1/2 -translate-x-1/2 drop-shadow-[0_0_6px_rgba(250,204,21,0.8)] opacity-0 scale-50 transition-all duration-350 motion-reduce:transition-none motion-reduce:opacity-100 motion-reduce:scale-100"></i>` : ''}
                    <img src="${d.photoURL || 'https://ui-avatars.com/api/?name=' + encodeURIComponent(displayName)}" class="${t.avatar} rounded-full object-cover ring-4 ${ringClass} ${glowClass}">
                    <div class="absolute -bottom-1 -right-1 w-6 h-6 rounded-full bg-[var(--card-bg-color)] border-2 border-[var(--card-border-color)] flex items-center justify-center text-xs font-black ${t.textColor}">${rank}</div>
                </div>                
                <p class="font-bold text-xs sm:text-sm text-center leading-[1.15] line-clamp-2 min-h-[2.3em] px-0.5 text-[var(--text-color)]">${escapeHTML(displayName)}</p>
                <p class="flex items-center justify-center gap-1 text-[11px] font-semibold mb-2">
    <i class="fa-solid ${isStreak ? 'fa-fire text-orange-400' : 'fa-star text-yellow-400'} text-[10px]"></i>
    <span class="bg-clip-text text-transparent bg-gradient-to-r ${valGradient}">${valDisplay}</span>
</p>
                <div class="w-full ${t.standH} rounded-t-lg bg-gradient-to-t ${t.standBg} shadow-inner"></div>
            </div>`;
    }
    html += '</div>';
    if (podiumEl) podiumEl.innerHTML = html;
    return html;
}
function playLeaderboardReveal() {
    const cols = document.querySelectorAll('#leaderboard-podium .lb-podium-col');
    if (!cols.length) return;
    const revealCls = ['opacity-100', 'translate-y-0', 'scale-100'];
    const hiddenCls = ['opacity-0', 'translate-y-6', 'scale-90'];
    cols.forEach(el => { el.classList.remove(...revealCls); el.classList.add(...hiddenCls); });
    const crown = document.querySelector('#leaderboard-podium .lb-podium-crown');
    if (crown) { crown.classList.remove('opacity-100', 'scale-100'); crown.classList.add('opacity-0', 'scale-50'); }
    void document.body.offsetWidth;
    [3, 2, 1].forEach((rank, idx) => {
        const el = document.querySelector(`#leaderboard-podium .lb-podium-col[data-rank="${rank}"]`);
        if (el) setTimeout(() => { el.classList.remove(...hiddenCls); el.classList.add(...revealCls); }, idx * 160);
    });
    setTimeout(() => {
        if (crown) { crown.classList.remove('opacity-0', 'scale-50'); crown.classList.add('opacity-100', 'scale-100'); }
    }, 3 * 160 + 180);
}
function updateLeaderboardCountdown() {
    const el = document.getElementById('leaderboard-countdown-text');
    if (!el) return;
    const now = new Date();
    const day = now.getDay();
    const daysUntil = ((8 - day) % 7) || 7;
    const next = new Date(now);
    next.setDate(now.getDate() + daysUntil);
    next.setHours(0, 0, 0, 0);
    const totalMin = Math.max(0, Math.floor((next - now) / 60000));
    const d = Math.floor(totalMin / 1440);
    const h = Math.floor((totalMin % 1440) / 60);
    const m = totalMin % 60;
    const prefix = translations[settings.language].leaderboardResetsIn;
    const unit = settings.language === 'id' ? { d: 'h', h: 'j', m: 'm' } : { d: 'd', h: 'h', m: 'm' };
    el.textContent = d > 0 ? `${prefix} ${d}${unit.d} ${h}${unit.h}` : `${prefix} ${h}${unit.h} ${m}${unit.m}`;
}
function startLeaderboardCountdown() {
    updateLeaderboardCountdown();
    stopLeaderboardCountdown();
    lbCountdownInterval = setInterval(updateLeaderboardCountdown, 30000);
}
function stopLeaderboardCountdown() {
    if (lbCountdownInterval) { clearInterval(lbCountdownInterval); lbCountdownInterval = null; }
}
const loadLeaderboard = async () => {
    const listContainer = document.getElementById('leaderboard-list');
    if (!listContainer || isLeaderboardLoading) return; 
    isLeaderboardLoading = true;
        const lbCardReset = listContainer.closest('.card');
    if (lbCardReset) lbCardReset.style.display = '';
    document.getElementById('leaderboard-invite')?.classList.add('hidden');
    if (!listContainer.querySelector('.skeleton-block')) {
        listContainer.innerHTML = renderLeaderboardSkeleton();
    }
    try {
        if (!navigator.onLine) throw new Error('offline');
        const q = query(collection(db, "users"), orderBy("totalScore", "desc"), limit(50));
        const [querySnapshot] = await Promise.all([
            getDocs(q),
            new Promise(resolve => setTimeout(resolve, SKELETON_MIN_DELAY))
        ]);
        leaderboardAllData = [];
        querySnapshot.forEach((docSnap) => { leaderboardAllData.push({ id: docSnap.id, ...docSnap.data() }); });
        renderLeaderboardRows(leaderboardAllData, leaderboardCurrentTab);
    } catch (error) {
        console.error("Leaderboard Error:", error);
                document.getElementById('leaderboard-invite')?.classList.add('hidden');
        const podiumErrEl = document.getElementById('leaderboard-podium');
        if (podiumErrEl) podiumErrEl.innerHTML = '';
        listContainer.innerHTML = `
            <div class="p-10 text-center flex flex-col items-center gap-4 animate-fadeIn">
                <div class="w-16 h-16 bg-[rgba(var(--error-color-rgb),0.1)] rounded-full flex items-center justify-center">
                    <i class="fa-solid fa-triangle-exclamation text-3xl text-[var(--error-color)]"></i>
                </div>
                <div>
                    <p class="text-[var(--error-color)] font-bold text-lg">${translations[settings.language].leaderboardError}</p>
                    <p class="text-[var(--subtle-text-color)] text-sm mt-1">${translations[settings.language].leaderboardErrorSub}</p>
                </div>
                <button id="retry-leaderboard-btn" class="btn btn-secondary px-6 py-2 flex items-center gap-2 border border-[var(--card-border-color)] hover:bg-[var(--secondary-hover-color)] transition-all active:scale-95">
                    <i class="fa-solid fa-rotate-right text-xs"></i><span>${translations[settings.language].retryBtn}</span>
                </button>
            </div>
        `;
        document.getElementById('retry-leaderboard-btn')?.addEventListener('click', loadLeaderboard);
    } finally {
        isLeaderboardLoading = false; 
    }
};
function renderLeaderboardRows(allData, tab) {
    const listContainer = document.getElementById('leaderboard-list');
    if (!listContainer) return;
    listContainer.style.transition = 'none';
    listContainer.classList.remove('active-slide');
    listContainer.classList.add('leaderboard-slide');
    let data = allData;
    if (leaderboardSortMode === 'streak') {
        data = [...allData].sort((a, b) => (b.streak || 0) - (a.streak || 0));
    } else if (tab === 'thisweek') {
        const now = new Date();
        const monday = new Date(now);
        monday.setDate(now.getDate() - ((now.getDay() + 6) % 7));
        monday.setHours(0, 0, 0, 0);
        const currentWeekStart = monday.toISOString();
        data = allData.filter(d => d.weekStart === currentWeekStart && (d.weeklyScore || 0) > 0)
                      .sort((a, b) => (b.weeklyScore || 0) - (a.weeklyScore || 0));
    }
    let html = '';
    if (!isRealUser(auth && auth.currentUser)) {
        html += `
            <div class="bg-[rgba(var(--primary-color-rgb),0.14)] p-4 m-2 rounded-lg border border-[var(--primary-color)] text-center flex flex-col items-center gap-2 shadow-[0_0_15px_rgba(var(--primary-color-rgb),0.2)] mb-4">
                <p class="text-sm font-semibold text-[var(--text-color)]">${translations[settings.language].leaderboardGuestCTA}</p>
                <button id="leaderboard-login-btn" class="btn btn-primary btn-shimmer px-6 py-2 shadow-md flex items-center gap-2">
                    <i class="fa-brands fa-google"></i> <span>${translations[settings.language].loginBtn}</span>
                </button>
            </div>`;
    }
    if (data.length === 0) {
        renderLeaderboardPodium([], tab);
        html += `
            <div class="p-10 text-center flex flex-col items-center gap-4 animate-fadeIn">
                <div class="w-16 h-16 bg-[rgba(var(--primary-color-rgb),0.1)] rounded-full flex items-center justify-center">
                    <i class="fa-solid fa-calendar-xmark text-3xl text-[var(--primary-color)]"></i>
                </div>
                <div>
                    <p class="text-[var(--text-color)] font-bold text-lg">${translations[settings.language].leaderboardNoData || 'No data for this period.'}</p>
                    <p class="text-[var(--subtle-text-color)] text-sm mt-1">${translations[settings.language].leaderboardNoDataSub || 'Be the first to score points and claim the top spot!'}</p>
                </div>
            </div>`;
        listContainer.innerHTML = `<div class="p-1 pb-2">${html}</div>`;
        requestAnimationFrame(() => {
            listContainer.style.transition = '';
            requestAnimationFrame(() => listContainer.classList.add('active-slide'));
        });
        document.getElementById('leaderboard-login-btn')?.addEventListener('click', handleLogin);
                const emptyCard = listContainer.closest('.card');
        if (emptyCard) emptyCard.style.display = '';
        document.getElementById('leaderboard-invite')?.classList.add('hidden');
        return;
    }
    renderLeaderboardPodium(data.slice(0, 3), tab);
    const formatLbStreak = (days) => {
        if (days <= 0) return `0d`;
        const years = Math.floor(days / 365);
        if (years >= 2) return `${years}yrs`;
        if (years === 1) return `1yr`;
        return `${days}d`;
    };
    const isStreakSort = leaderboardSortMode === 'streak';
    const buildRow = (d, rank, sticky) => {
        const isMe = auth && auth.currentUser && auth.currentUser.uid === d.id;
        const userLevel = calculateLevel(d.totalScore || 0);
        const displayName = d.username || 'User' + Math.floor(1000 + Math.random() * 9000);
        const streakLabel = formatLbStreak(d.streak || 0);
        const xpVal = formatXP(tab === 'thisweek' ? (d.weeklyScore || 0) : (d.totalScore || 0));
        const primaryVal = isStreakSort ? streakLabel : xpVal;
        const primaryGradient = isStreakSort ? 'from-orange-400 to-amber-500' : 'from-[var(--primary-color)] to-[#a78bfa]';
        const primaryIcon = isStreakSort ? 'fa-fire text-orange-400' : 'fa-star text-yellow-400';
        const metaLine = isStreakSort
            ? `<i class="fa-solid fa-star text-[var(--primary-color)] text-[10px]"></i>${xpVal} &middot; Lv.${userLevel}`
            : `<i class="fa-solid fa-fire text-orange-500 text-[10px]"></i>${streakLabel} &middot; Lv.${userLevel}`;
        const wrapClass = sticky
    ? 'sticky bottom-0 mt-2 border-2 z-10 border-[var(--primary-color)] bg-[rgba(var(--primary-color-rgb),0.15)] shadow-[0_0_12px_rgba(var(--primary-color-rgb),0.5)]'
    : `mb-2 ${isMe ? 'border-2 border-[var(--primary-color)] bg-[rgba(var(--primary-color-rgb),0.15)] shadow-[0_0_12px_rgba(var(--primary-color-rgb),0.5)]' : 'border-[var(--card-border-color)] bg-[var(--card-bg-color)]'}`;
        const rankColor = sticky ? 'text-[var(--primary-color)]' : 'text-[var(--subtle-text-color)]';
        const nameColor = sticky ? 'text-[var(--primary-color)]' : (isMe ? 'text-[var(--primary-color)]' : 'text-[var(--text-color)]');
        const youTag = sticky ? ` <span class="font-normal opacity-70">(${translations[settings.language].leaderboardYou})</span>` : '';
        return `
            <div class="flex items-center gap-2.5 p-2.5 rounded-xl border ${wrapClass}">
                <div class="w-5 flex-shrink-0 text-center font-bold text-xs ${rankColor}">${rank}</div>
                <img src="${d.photoURL || 'https://ui-avatars.com/api/?name=' + encodeURIComponent(displayName)}" class="w-8 h-8 rounded-full object-cover border border-[var(--card-border-color)] flex-shrink-0">
                <div class="flex-1 min-w-0 text-left">
                    <p class="font-semibold text-sm truncate ${nameColor}">${escapeHTML(displayName)}${youTag}</p>
                    <p class="text-[11px] text-[var(--subtle-text-color)] flex items-center gap-1 mt-0.5">
                        ${metaLine}
                    </p>
                </div>
                <div class="flex-shrink-0 flex items-center gap-1">
                    <i class="fa-solid ${primaryIcon} text-xs"></i>
                    <span class="font-bold text-sm bg-clip-text text-transparent bg-gradient-to-r ${primaryGradient}">${primaryVal}</span>
                </div>
            </div>`;
    };
    data.slice(3).forEach((d, i) => { html += buildRow(d, i + 4, false); });
    listContainer.innerHTML = `<div class="p-1 pb-2">${html}</div>`;
    if (auth && auth.currentUser) {
        const myIndex = data.findIndex(d => d.id === auth.currentUser.uid);
        if (myIndex !== -1) {
            listContainer.insertAdjacentHTML('beforeend', buildRow(data[myIndex], myIndex + 1, true));
        }
    }
        const lbCard = listContainer.closest('.card');
    if (lbCard) {
        const hasRows = data.length > 3
            || !!listContainer.querySelector('.sticky')
            || !!listContainer.querySelector('#leaderboard-login-btn');
        lbCard.style.display = hasRows ? '' : 'none';
    }
    const inviteEl = document.getElementById('leaderboard-invite');
    if (inviteEl) inviteEl.classList.toggle('hidden', !(data.length >= 1 && data.length < LB_INVITE_MIN_PLAYERS));
    requestAnimationFrame(() => {
        listContainer.style.transition = '';
        requestAnimationFrame(() => listContainer.classList.add('active-slide'));
    });
    if (!isRealUser(auth && auth.currentUser)) document.getElementById('leaderboard-login-btn')?.addEventListener('click', handleLogin);
    playLeaderboardReveal();
}
function setLeaderboardSort(mode) {
    if (leaderboardSortMode === mode) return;
    leaderboardSortMode = mode;
    const xpBtn = document.getElementById('lb-sort-xp');
    const streakBtn = document.getElementById('lb-sort-streak');
    const periodTabs = document.getElementById('lb-period-tabs');
    const banner = document.getElementById('leaderboard-week-banner');
    if (xpBtn && streakBtn) {
        if (mode === 'xp') {
            xpBtn.style.background = 'rgba(var(--primary-color-rgb),0.18)';
            xpBtn.style.color = 'var(--primary-color)';
            xpBtn.style.borderColor = 'rgba(var(--primary-color-rgb),0.4)';
            streakBtn.style.background = 'transparent';
            streakBtn.style.color = 'var(--subtle-text-color)';
            streakBtn.style.borderColor = 'var(--card-border-color)';
        } else {
            streakBtn.style.background = 'rgba(249,115,22,0.18)';
            streakBtn.style.color = '#fb923c';
            streakBtn.style.borderColor = 'rgba(249,115,22,0.4)';
            xpBtn.style.background = 'transparent';
            xpBtn.style.color = 'var(--subtle-text-color)';
            xpBtn.style.borderColor = 'var(--card-border-color)';
        }
    }
    if (periodTabs) periodTabs.style.display = mode === 'streak' ? 'none' : 'flex';
    if (mode === 'streak') {
        if (banner) banner.style.display = 'none';
        stopLeaderboardCountdown();
    } else if (leaderboardCurrentTab === 'thisweek') {
        if (banner) banner.style.display = 'flex';
        startLeaderboardCountdown();
    }
    if (leaderboardAllData.length > 0) renderLeaderboardRows(leaderboardAllData, leaderboardCurrentTab);
}
function filterLeaderboard(tab) {
    leaderboardCurrentTab = tab;
    const indicator = document.getElementById('lb-tab-indicator');
    const allBtn = document.getElementById('tab-alltime');
    const weekBtn = document.getElementById('tab-thisweek');
    const banner = document.getElementById('leaderboard-week-banner');
    if (indicator) indicator.style.transform = tab === 'thisweek' ? 'translateX(100%)' : 'translateX(0)';
    if (allBtn && weekBtn) {
        allBtn.classList.remove('text-[#241b03]', 'text-[var(--subtle-text-color)]');
        weekBtn.classList.remove('text-[#241b03]', 'text-[var(--subtle-text-color)]');
        allBtn.classList.add(tab === 'alltime' ? 'text-[#241b03]' : 'text-[var(--subtle-text-color)]');
        weekBtn.classList.add(tab === 'thisweek' ? 'text-[#241b03]' : 'text-[var(--subtle-text-color)]');
    }
    if (banner) banner.style.display = tab === 'thisweek' ? 'flex' : 'none';
    if (tab === 'thisweek') startLeaderboardCountdown();
    else stopLeaderboardCountdown();
    if (leaderboardAllData.length > 0) renderLeaderboardRows(leaderboardAllData, tab);
}
// --- Home Screen Leaderboard Preview (top 3, lightweight — separate from the full leaderboard screen) ---
async function loadHomeLeaderboardPreview() {
    const wrap = document.getElementById('home-leaderboard-preview');
    if (!wrap) return;
    wrap.innerHTML = renderHomeLeaderboardSkeleton();
    try {
        if (!navigator.onLine) throw new Error('offline');
        const q = query(collection(db, "users"), orderBy("totalScore", "desc"), limit(3));
        const querySnapshot = await getDocs(q);
        const data = [];
        querySnapshot.forEach((docSnap) => data.push({ id: docSnap.id, ...docSnap.data() }));
        renderHomeLeaderboardPreview(data);
    } catch (error) {
        console.error("Home leaderboard preview error:", error);
        wrap.innerHTML = `<p class="text-center text-xs py-3" style="color:var(--subtle-text-color);">${translations[settings.language].leaderboardError || 'Error loading leaderboard.'}</p>`;
    }
}
function renderHomeLeaderboardSkeleton(count = 3) {
    let rows = '';
    for (let i = 0; i < count; i++) {
        rows += `<div class="flex items-center gap-2.5 p-2.5 rounded-xl mb-1.5">
            <div class="skeleton-block w-5 h-5 rounded-full flex-shrink-0"></div>
            <div class="skeleton-block w-8 h-8 rounded-full flex-shrink-0"></div>
            <div class="flex-1 min-w-0"><div class="skeleton-block h-3 w-20 rounded-full mb-1.5"></div><div class="skeleton-block h-2.5 w-14 rounded-full"></div></div>
            <div class="skeleton-block h-3.5 w-10 rounded-full flex-shrink-0"></div>
        </div>`;
    }
    return rows;
}
function renderHomeLeaderboardPreview(data) {
    const wrap = document.getElementById('home-leaderboard-preview');
    if (!wrap) return;
    if (!data || data.length === 0) {
        wrap.innerHTML = `<p class="text-center text-xs py-3" style="color:var(--subtle-text-color);">${translations[settings.language].leaderboardNoData || 'No data for this period.'}</p>`;
        return;
    }
    const formatPreviewStreak = (days) => {
        if (days <= 0) return '0d';
        const years = Math.floor(days / 365);
        if (years >= 2) return `${years}yrs`;
        if (years === 1) return `1yr`;
        return `${days}d`;
    };
    const rankTextColors = ['text-yellow-400', 'text-gray-300', 'text-amber-600'];
    wrap.innerHTML = data.map((d, i) => {
        const isMe = auth && auth.currentUser && auth.currentUser.uid === d.id;
        const displayName = d.username || 'User' + Math.floor(1000 + Math.random() * 9000);
        const userLevel = calculateLevel(d.totalScore || 0);
        const xpVal = formatXP(d.totalScore || 0);
        const streakLabel = formatPreviewStreak(d.streak || 0);
        const wrapStyle = isMe
            ? 'border:2px solid var(--primary-color); background:rgba(var(--primary-color-rgb),0.15); box-shadow:0 0 12px rgba(var(--primary-color-rgb),0.5);'
            : 'border:1px solid var(--card-border-color); background:var(--card-bg-color);';
        return `
        <div class="flex items-center gap-2.5 p-2.5 rounded-xl mb-1.5 last:mb-0" style="${wrapStyle}">
            <div class="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-black flex-shrink-0 bg-[var(--card-bg-color)] border border-[var(--card-border-color)] ${rankTextColors[i] || 'text-subtle'}">${i + 1}</div>
            <img src="${d.photoURL || 'https://ui-avatars.com/api/?name=' + encodeURIComponent(displayName)}" class="w-8 h-8 rounded-full object-cover border border-[var(--card-border-color)] flex-shrink-0">
            <div class="flex-1 min-w-0 text-left">
                <p class="font-semibold text-sm truncate" style="color:${isMe ? 'var(--primary-color)' : 'var(--text-color)'};">${escapeHTML(displayName)}</p>
                <p class="text-[11px] text-[var(--subtle-text-color)] flex items-center gap-1 mt-0.5">
                    <i class="fa-solid fa-fire text-orange-500 text-[10px]"></i>${streakLabel} &middot; Lv.${userLevel}
                </p>
            </div>
            <div class="flex-shrink-0 flex items-center gap-1">
                <i class="fa-solid fa-star text-yellow-400 text-xs"></i>
                <span class="font-bold text-sm bg-clip-text text-transparent bg-gradient-to-r from-[var(--primary-color)] to-[#a78bfa]">${xpVal}</span>
            </div>
        </div>`;
    }).join('');
}
// ============================================================================
// 10B. CAROUSEL HISTORY (Quick Explore & Quiz Modes carousel)
// ============================================================================
const CAROUSEL_MIN_DISTINCT = 4; // minimal id berbeda sebelum carousel muncul
const CAROUSEL_MAX_ITEMS = 4;    // jumlah chip yang ditampilkan
function _loadHistoryMap(key) {
    try { return JSON.parse(localStorage.getItem(key) || '{}'); } catch (e) { return {}; }
}
function recordCategoryVisit(id) {
    if (!id) return;
    const history = _loadHistoryMap('flagx-category-history');
    history[id] = Date.now();
    localStorage.setItem('flagx-category-history', JSON.stringify(history));
}
function recordModeVisit(id) {
    if (!id) return;
    const history = _loadHistoryMap('flagx-mode-history');
    history[id] = Date.now();
    localStorage.setItem('flagx-mode-history', JSON.stringify(history));
}
function getCarouselIds(historyKey, validIds) {
    const history = _loadHistoryMap(historyKey);
    const visited = validIds.filter(id => history[id]);
    if (visited.length < CAROUSEL_MIN_DISTINCT) return [];
    const sorted = visited.sort((a, b) => history[b] - history[a]); // terbaru dulu, urutan ini langsung dipakai (kiri = paling baru)
    return sorted.slice(0, CAROUSEL_MAX_ITEMS);
}
// ============================================================================
// 11. LIBRARY, BOOKMARKS & FOTD
// ============================================================================
const LIBRARY_CATEGORY_DEFS = [
    { id: 'bookmarks', icon: 'fa-bookmark', action: () => showBookmarksLibrary(), span: 'md:col-span-2' },
    { id: 'official', icon: 'fa-flag', action: () => showLibrary('official') },
    { id: 'continent', icon: 'fa-earth-americas', action: () => showScreen('continent-library-screen') },
    { id: 'subdivisions', icon: 'fa-building-flag', action: () => showScreen('subdivision-library-screen') },
    { id: 'territories', icon: 'fa-signs-post', action: () => showScreen('territory-library-screen') },
    { id: 'historical', icon: 'fa-scroll', action: () => showScreen('historical-library-screen') },
    { id: 'organizations', icon: 'fa-handshake', action: () => showLibrary('organizations') },
    { id: 'unofficial', icon: 'fa-gavel', action: () => showLibrary('unofficial'), span: 'md:col-span-2' }
];
function renderLibraryCategories() {
    const container = document.querySelector('#library-categories-screen .grid');
    if (!container) return;
    container.innerHTML = '';
    LIBRARY_CATEGORY_DEFS.forEach(cat => {
        const card = document.createElement('div');
        card.className = `card accent-card p-4 rounded-lg text-left flex flex-col justify-between ${cat.span || ''}`;
        card.style.setProperty('--card-accent', accentColors[cat.id] || '');        
        card.innerHTML = `
            <div>
                <h3 class="font-bold text-lg flex items-center"><i class="fa-solid ${cat.icon} fa-fw mr-3 accent-icon"></i>${translations[settings.language]['lib_'+cat.id+'_title']}</h3>
                <p class="text-sm text-subtle pl-9">${translations[settings.language]['lib_'+cat.id+'_desc'] || ''}</p>
            </div>
            <div class="mt-4"><button class="btn btn-view-outline w-full py-2 flex items-center justify-center gap-2"><span data-translate-key="viewBtn">${translations[settings.language].viewBtn}</span><i class="fa-solid fa-chevron-right text-xs"></i></button></div>`;
        card.querySelector('button').onclick = cat.action;
        container.appendChild(card);
    });
}
// "A", "A and B", "A, B, and C" (EN) / "A, B, dan C" (ID); fallback ke koma kalau Intl.ListFormat tidak ada
function formatNameList(names) {
    const lang = settings.language === 'id' ? 'id' : 'en';
    try { return new Intl.ListFormat(lang, { style: 'long', type: 'conjunction' }).format(names); }
    catch (e) { return names.join(', '); }
}
// entry = { skipped: ["Nama", ...], reason?: "new" | "outdated" }  (tanpa reason = belum ada desain)
function buildSkippedNoteText(entry) {
    const lang = settings.language;
    const reason = (entry.reason === 'new' || entry.reason === 'outdated') ? entry.reason : 'default';
    const key = `libNoteSkipped_${reason}_${entry.skipped.length === 1 ? 'one' : 'many'}`;
    const template = (translations[lang] && translations[lang][key]) || translations.en[key] || '';
    const list = formatNameList(entry.skipped);
    return template.replace('{names}', () => list);   // fungsi, supaya "$" di nama tidak ditafsirkan khusus
}
// ---- Library notes: tombol ℹ️ (data diisi manual di libraryNotes.js) ----
const hasNote = (v) => v !== undefined && v !== null && v !== false;
function resolveNoteText(value, fallbackKey, vars = {}) {
    if (value && typeof value === 'object' && Array.isArray(value.skipped) && value.skipped.length) {
        return buildSkippedNoteText(value);
    }
    const lang = settings.language;
    let text = '';
    if (typeof value === 'string') text = value;
    else if (value && typeof value === 'object') text = value[lang] || value.en || '';
    if (!text) text = (translations[lang] && translations[lang][fallbackKey]) || translations.en[fallbackKey] || '';
    return text.replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? vars[k] : ''));
}
function getLibraryNote(category, country, type) {
    const entry = libraryNotes && libraryNotes[category] && libraryNotes[category][country];
    if (!hasNote(entry)) return null;
    if (category === 'historical') return entry;
    return (entry && typeof entry === 'object' && hasNote(entry[type])) ? entry[type] : null;
}
function createLibraryNoteButton(onOpen) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lib-note-btn';
    btn.setAttribute('aria-label', (translations[settings.language] && translations[settings.language].libNoteBtnLabel) || 'More info');
    btn.innerHTML = '<i class="fa-solid fa-circle-info"></i>';
    btn.onclick = (e) => { e.stopPropagation(); onOpen(); };
    return btn;
}
function openLibraryNoteModal(text) {
    const modal = document.getElementById('library-note-modal');
    if (!modal) return;
    const body = document.getElementById('library-note-modal-text');
    if (body) body.textContent = text;
    modal.classList.add('active');
    document.body.classList.add('modal-open');
}
function closeLibraryNoteModal() {
    document.getElementById('library-note-modal')?.classList.remove('active');
    document.body.classList.remove('modal-open');
}
// Pasang / lepas tombol ℹ️ di sebelah judul (h2). onOpen = null -> tombol dilepas.
// h2 dibungkus wrapper supaya teks judul (yang di-update lewat textContent saat ganti bahasa)
// tidak menghapus tombolnya.
function setTitleNoteButton(titleEl, onOpen) {
    if (!titleEl || !titleEl.parentElement) return;
    let wrap = titleEl.parentElement;
    if (!wrap.classList.contains('lib-title-wrap')) {
        if (!onOpen) return;
        wrap = document.createElement('div');
        wrap.className = 'lib-title-wrap';
        titleEl.parentElement.insertBefore(wrap, titleEl);
        wrap.appendChild(titleEl);
    }
    wrap.querySelector('.lib-note-btn')?.remove();
    if (onOpen) wrap.appendChild(createLibraryNoteButton(onOpen));
}
// Layar pilih negara Subdivisions / Territories / Historical
// cfg = { noDesign: [...], noEntries: [...], noDesignText?, noEntriesText? } dari libraryNotes.js
function buildCountryNoteText(cfg, cat) {
    if (!cfg) return '';
    const noDesign = Array.isArray(cfg.noDesign) ? cfg.noDesign : [];
    const noEntries = Array.isArray(cfg.noEntries) ? cfg.noEntries : [];
    const parts = [];
    if (noDesign.length) parts.push(resolveNoteText(cfg.noDesignText, 'libNoteNoDesignCountries', { countries: noDesign.join(', ') }));
    if (noEntries.length) parts.push(resolveNoteText(cfg.noEntriesText, 'libNoteNoEntries_' + cat, { countries: noEntries.join(', ') }));
    return parts.join('\n\n');
}
function applyCountrySelectionNotes() {
    [['subdivision-library-screen', 'subdivisions'], ['territory-library-screen', 'territories'], ['historical-library-screen', 'historical']].forEach(([screenId, cat]) => {
        const cfg = countrySelectionNotes && countrySelectionNotes[cat];
        setTitleNoteButton(
            document.querySelector(`#${screenId} h2`),
            buildCountryNoteText(cfg, cat) ? () => openLibraryNoteModal(buildCountryNoteText(cfg, cat)) : null
        );
    });
}
function renderSelectorScreen(screenId, items, action) {
    const container = document.querySelector(`#${screenId} .grid`);
    if (!container) return;
    container.innerHTML = '';
    items.forEach(item => {
        const button = document.createElement('button');
        button.className = 'btn card p-4 rounded-lg';
        button.textContent = item;
        button.onclick = () => action(item);
        container.appendChild(button);
    });
}
// Filter tombol negara di screen Subdivisions/Territories/Historical
function filterCountrySelector(inputEl) {
    const screen = inputEl.closest('.screen');
    if (!screen) return;
    const searchTerm = inputEl.value.toLowerCase().trim();
    const grid = screen.querySelector('.grid');
    if (!grid) return;
    const buttons = grid.querySelectorAll('button');
    let visibleCount = 0;
    buttons.forEach(btn => {
        const match = btn.textContent.toLowerCase().includes(searchTerm);
        btn.style.display = match ? '' : 'none';
        if (match) visibleCount++;
    });
    let emptyState = grid.querySelector('.selector-empty-state');
    if (visibleCount === 0 && buttons.length > 0) {
        if (!emptyState) {
            emptyState = document.createElement('p');
            emptyState.className = 'selector-empty-state col-span-full py-10 text-center text-subtle text-sm';
            emptyState.textContent = translations[settings.language].searchNoFlags || 'No results found.';
            grid.appendChild(emptyState);
        } else {
            emptyState.style.display = 'block';
        }
    } else if (emptyState) {
        emptyState.style.display = 'none';
    }
}
function showLibrary(category, subCategory = null, level = 1) {
    recordCategoryVisit(category);
    localStorage.setItem('libraryState', JSON.stringify({ category, subCategory, level }));
    let data = [], titleKey = '', title = '', backScreen = 'library-categories-screen';
    switch(category) {
        case 'official': data = [...officialCountries]; titleKey = 'lib_official_title'; break;
        case 'subdivisions': data = subdivisions.filter(s => s.country === subCategory && matchesAdminLevel(s, level)); title = level === 1 ? `${subCategory} Subdivisions` : `${subCategory} · Level ${level}${level >= 3 ? '+' : ''}`; backScreen = 'subdivision-library-screen'; break;
        case 'territories': data = territories.filter(t => t.country === subCategory); title = `${subCategory} Territories`; backScreen = 'territory-library-screen'; break;
        case 'unofficial': data = [...unofficial]; titleKey = 'lib_unofficial_title'; break;
        case 'historical': data = historicalFlags.filter(h => h.country === subCategory); title = `${subCategory} Historical Flags`; backScreen = 'historical-library-screen'; break;
        case 'organizations': data = [...worldOrganizations]; titleKey = 'lib_organizations_title'; break;
        case 'continent': 
            if (continentFlags[subCategory]) {
                data = [...continentFlags[subCategory]]; 
                data.sort((a, b) => {
                    const typeCompare = (a.type || '').localeCompare(b.type || '');
                    if (typeCompare !== 0) return typeCompare;
                    return a.name.localeCompare(b.name);
                });
            }
            title = `${subCategory} Flags`; backScreen = 'continent-library-screen'; break;
    }
    const titleEl = document.getElementById('library-title-display');
    if (titleEl) {
        if (titleKey) {
            titleEl.dataset.translateKey = titleKey;
            titleEl.textContent = (translations[settings.language] && translations[settings.language][titleKey]) || titleKey;
        } else {
            delete titleEl.dataset.translateKey; titleEl.textContent = title;
        }
    }
    const pageNote = category === 'historical' ? getLibraryNote('historical', subCategory) : null;
    setTitleNoteButton(titleEl, hasNote(pageNote) ? () => openLibraryNoteModal(resolveNoteText(pageNote, 'libNoteHistoricalDefault', { country: subCategory })) : null);
    const backBtn = document.getElementById('back-from-library-btn');
    if (backBtn) backBtn.onclick = () => { localStorage.removeItem('libraryState'); showScreen(backScreen); };
    const grid = document.getElementById('library-grid');
    if (!grid) return;
    
    const fragment = document.createDocumentFragment();
    grid.innerHTML = '';
    grid.className = "grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-6 w-full";
    
    if (!data || data.length === 0) {
        grid.innerHTML = `<p class="col-span-full text-center text-subtle">${translations[settings.language].libNoFlags}</p>`;
        showScreen('library-display-screen');
        return;
    }
    let currentType = null; 
    let isFirstHeading = true;
    const bmarkSet = loadBookmarks(); // Dipindah ke luar loop — sebelumnya ke-panggil ULANG buat SETIAP flag (ratusan kali per buka Library)
        data.forEach(item => {
        if (item.type && item.type !== currentType) {
            currentType = item.type;
            const subHeading = document.createElement('div');
            const topSpacing = isFirstHeading ? 'mt-1.5' : 'mt-10';
            subHeading.className = `col-span-full ${topSpacing} mb-4 border-b-2 border-[var(--card-border-color)] pb-3`;
            subHeading.innerHTML = `<h3 class="text-xl font-bold text-[var(--primary-color)] flex items-center justify-start gap-3 text-left"><i class="fa-solid fa-layer-group opacity-70"></i>${currentType}</h3>`;
            const typeNote = (category === 'subdivisions' || category === 'territories') ? getLibraryNote(category, subCategory, currentType) : null;
            if (hasNote(typeNote)) {
                const noteType = currentType;
                subHeading.querySelector('h3').appendChild(createLibraryNoteButton(() => openLibraryNoteModal(resolveNoteText(typeNote, 'libNoteTypeDefault', { type: noteType, country: subCategory }))));
            }
            fragment.appendChild(subHeading);
            isFirstHeading = false;
        }
        let displayName = item.name;
        let infoInParentheses = "";
        const match = displayName.match(/\(([^)]+)\)/);
        if (match) {
            infoInParentheses = match[1];
            displayName = displayName.replace(/\s*\([^)]*\)/g, "").trim();
        }
        let badgeHTML = '';
        if (item.status && item.status !== 'Official') {
            const unofficialLabel = (translations[settings.language] && translations[settings.language].unofficialModalTitle) || 'Unofficial';
            // ← UBAH: atribut onclick="..." dihapus
            badgeHTML = `<span class="status-badge badge-unofficial"><i class="fa-solid fa-circle-info mr-1"></i>${unofficialLabel}</span>`;
        }
        let subText = item.capital || item.years || item.year || infoInParentheses || "";
        const sourceBadgeHTML = item.source ? `<span class="flag-source-badge">${item.source}</span>` : '';
        const card = document.createElement('div');
        card.className = 'card lib-flag-card rounded-lg p-2 text-center flex flex-col items-center animate-fadeIn relative overflow-hidden';
        card.dataset.name = item.name.toLowerCase();
        const isStarred = bmarkSet.has(item.name);
        const flagVisual = hasFlagImage(item)
            ? `<img src="${item.flag}" alt="${item.name} flag" class="flag-img w-full h-full object-cover transition-opacity duration-300" loading="lazy" onerror="this.onerror=null; this.src='https://placehold.co/600x400?text=Dead+Link'; this.style.opacity=1;" onload="this.style.opacity=1" />`
            : `<span class="text-subtle text-[10px] font-semibold leading-tight px-2 text-center" data-translate-key="noDesignAvailable">${translations[settings.language].noDesignAvailable || 'No design available.'}</span>`;
        card.innerHTML = `
            ${badgeHTML}
            <button class="bookmark-btn absolute top-1 left-1 p-1 z-20 ${isStarred ? 'text-yellow-400' : 'text-gray-500 hover:text-yellow-300'}" onclick="event.stopPropagation(); toggleBookmarkUI(this, '${item.name.replace(/'/g, "\\'")}')">
                <i class="fa-${isStarred ? 'solid' : 'regular'} fa-star text-sm"></i>
            </button>    
            <div class="flag-wrapper mb-2 bg-[var(--secondary-color)] rounded overflow-hidden w-full aspect-[3/2] flex items-center justify-center">
    <div class="flag-img-frame">
        ${flagVisual}
        ${sourceBadgeHTML}
    </div>
</div>
            <div class="flex-grow flex flex-col justify-center py-1 w-full">
                <div class="flex flex-col w-full px-1">
                    <p class="font-semibold text-[13px] leading-tight break-words line-clamp-2">${displayName}</p>
                    <p class="text-subtle text-[10px] font-medium mt-1 break-words">${subText || '–'}</p>
                </div>
            </div>
            </div>`;
        // ← BARU: pasang klik badge lewat JS supaya bisa mengirim objek `item` utuh
        card.querySelector('.status-badge')?.addEventListener('click', (e) => {
            e.stopPropagation();
            openUnofficialInfoModal(item);
        });
        card.onclick = () => openLibraryQuickSheet(item, card);
        fragment.appendChild(card); 
    });
    grid.appendChild(fragment);
    const searchInput = document.getElementById('library-search-input');
    if (searchInput) searchInput.value = '';
    showScreen('library-display-screen');
}
function filterLibrary(event) {
    const searchTerm = event.target.value.toLowerCase();
    const grid = document.getElementById('library-grid');
    const cards = grid.querySelectorAll('.card');
    let visibleCount = 0;
    cards.forEach(card => {
        if ((card.dataset.name || '').includes(searchTerm)) {
            card.style.display = 'flex'; visibleCount++;
        } else {
            card.style.display = 'none';
        }
    });

    // Sembunyikan judul section tanpa kartu terlihat + rapikan margin judul pertama
    const headings = [];
    let current = null;
    Array.from(grid.children).forEach(el => {
        if (el.classList.contains('lib-section-heading')) {
            current = { el, hasVisible: false };
            headings.push(current);
        } else if (current && el.classList.contains('lib-flag-card') && el.style.display !== 'none') {
            current.hasVisible = true;
        }
    });
    let firstShown = true;
    headings.forEach(h => {
        h.el.style.display = h.hasVisible ? '' : 'none';
        if (h.hasVisible) {
            h.el.style.marginTop = firstShown ? '0.375rem' : ''; // mt-1.5 untuk yang paling atas
            firstShown = false;
        }
    });

    let emptyState = document.getElementById('library-empty-state');
    if (visibleCount === 0 && cards.length > 0) {
        if (!emptyState) {
            emptyState = document.createElement('div');
            emptyState.id = 'library-empty-state';
            emptyState.className = 'col-span-full py-16 text-center text-subtle flex flex-col items-center w-full';
            emptyState.innerHTML = `
                <i class="fa-solid fa-magnifying-glass text-5xl mb-4 opacity-30"></i>
                <p class="text-lg font-bold">${translations[settings.language].searchNoFlags}</p>
                <p class="text-sm">${translations[settings.language].searchTryDifferent}</p>`;
            grid.appendChild(emptyState);
        } else {
            emptyState.style.display = 'flex';
        }
    } else if (emptyState) {
        emptyState.style.display = 'none';
    }
}
// Bookmarks Logic
function loadBookmarks() {
    try { return new Set(JSON.parse(localStorage.getItem('flagx-bookmarks') || '[]')); }
    catch(e) { return new Set(); }
}
function saveBookmarks(bookmarks) {
    localStorage.setItem('flagx-bookmarks', JSON.stringify([...bookmarks]));
}
function toggleBookmarkUI(btn, flagName) {
    const bookmarks = loadBookmarks();
    let isStarred = false;
    if (bookmarks.has(flagName)) {
        bookmarks.delete(flagName);
        btn.classList.remove('text-yellow-400');
        btn.classList.add('text-gray-500');
        btn.innerHTML = '<i class="fa-regular fa-star text-sm"></i>';
        showToast(translations[settings.language].bookmarkRemoved || 'Bookmark removed');
    } else {
        bookmarks.add(flagName);
        btn.classList.remove('text-gray-500');
        btn.classList.add('text-yellow-400');
        btn.innerHTML = '<i class="fa-solid fa-star text-sm"></i>';
        showToast(translations[settings.language].bookmarkAdded || 'Bookmarked! ⭐');
    }
    saveBookmarks(bookmarks);
    btn.classList.remove('right-1');
    btn.classList.add('left-1', 'absolute', 'top-1');
}
function showBookmarksLibrary() {
    recordCategoryVisit('bookmarks'); // ← baru
    const b = loadBookmarks();
    const allFlags = [...officialCountries, ...subdivisions, ...territories, ...unofficial, ...historicalFlags, ...worldOrganizations];
    const data = allFlags.filter(f => b.has(f.name));
    
    const titleEl = document.getElementById('library-title-display');
    if (titleEl) {
        titleEl.dataset.translateKey = 'lib_bookmarks_title';
        titleEl.textContent = translations[settings.language].lib_bookmarks_title || 'My Bookmarks';
    }
    setTitleNoteButton(titleEl, null);
    
    const backBtn = document.getElementById('back-from-library-btn');
    if (backBtn) backBtn.onclick = () => { localStorage.removeItem('libraryState'); showScreen('library-categories-screen'); };
    
    const grid = document.getElementById('library-grid');
    if (!grid) return;
    grid.innerHTML = '';
    grid.className = 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-6 w-full';
    
    if (data.length === 0) {
        const emptyState = document.createElement('div');
        emptyState.className = 'col-span-full text-center py-12 text-subtle flex flex-col items-center justify-center';
        emptyState.innerHTML = `
            <i class="fa-regular fa-star text-5xl mb-4 opacity-40"></i>
            <p class="font-bold text-xl mb-1" data-translate-key="noBookmarksMsg">${translations[settings.language].noBookmarksMsg || "You haven't bookmarked any flags."}</p>
            <p class="text-sm mb-12" data-translate-key="noBookmarksSub">${translations[settings.language].noBookmarksSub || "Explore the library and click the star icon on any flag to save it here for a quick study session!"}</p>
            <button onclick="openBookmarkQuizTypeModal()" class="btn btn-primary w-[80%] max-w-[300px] py-3 text-white font-bold flex items-center justify-center gap-2 mx-auto shadow-lg">
                <i class="fa-solid fa-graduation-cap"></i> <span data-translate-key="startBookmarkQuiz">${translations[settings.language].startBookmarkQuiz || 'Study Quiz'}</span>
            </button>
        `;
        grid.appendChild(emptyState);
        showScreen('library-display-screen');
        return;
    }
    const studyBtn = document.createElement('div');
    studyBtn.className = 'col-span-full mb-2';
    studyBtn.innerHTML = `<button onclick="openBookmarkQuizTypeModal()" class="btn btn-primary w-full py-3 text-white font-bold flex items-center justify-center gap-2"><i class="fa-solid fa-graduation-cap"></i> <span data-translate-key="startBookmarkQuiz">${translations[settings.language].startBookmarkQuiz || 'Study Quiz'}</span></button>`;
    grid.appendChild(studyBtn);
    const fragment = document.createDocumentFragment();
    data.forEach(item => {
        const card = document.createElement('div');
        card.className = 'card lib-flag-card rounded-lg p-2 text-center flex flex-col items-center animate-fadeIn relative overflow-hidden';
        card.dataset.name = item.name.toLowerCase();
        const flagVisual = hasFlagImage(item)
            ? `<img src="${item.flag}" alt="${item.name} flag" class="flag-img w-full h-full object-cover" loading="lazy" onerror="this.onerror=null;this.src='https://placehold.co/600x400?text=No+Image';">`
            : `<span class="text-subtle text-[10px] font-semibold leading-tight px-2 text-center" data-translate-key="noDesignAvailable">${translations[settings.language].noDesignAvailable || 'No design available.'}</span>`;
        const sourceBadgeHTML = item.source ? `<span class="flag-source-badge">${item.source}</span>` : '';
        let displayName = item.name;
        let infoInParentheses = "";
        const parenMatch = displayName.match(/\(([^)]+)\)/);
        if (parenMatch) {
            infoInParentheses = parenMatch[1];
            displayName = displayName.replace(/\s*\([^)]*\)/g, "").trim();
        }
        const subText = item.capital || item.years || item.year || infoInParentheses || "";
        
        card.innerHTML = `
            <button class="bookmark-btn absolute top-1 left-1 p-1 z-20 text-yellow-400" onclick="event.stopPropagation(); toggleBookmarkUI(this, '${item.name.replace(/'/g, "\\'")}')">
                <i class="fa-solid fa-star text-sm"></i>
            </button>
            <div class="flag-wrapper mb-2 bg-[var(--secondary-color)] rounded overflow-hidden w-full aspect-[3/2] flex items-center justify-center">
                ${flagVisual}
                ${sourceBadgeHTML}
            </div>
            <div class="flex-grow flex flex-col justify-center py-1 w-full">
                 <div class="flex flex-col w-full px-1">
                    <p class="font-semibold text-[13px] leading-tight break-words line-clamp-2">${displayName}</p>
                    <p class="text-subtle text-[10px] font-medium mt-1 break-words">${subText || '–'}</p>
                 </div>
            </div>
            </div>`;
        card.onclick = () => openLibraryQuickSheet(item, card);
        fragment.appendChild(card);
    });
    grid.appendChild(fragment);
    showScreen('library-display-screen');
}
function openLibraryQuickSheet(item, cardEl) {
    const sheet = document.getElementById('library-quick-sheet');
    if (!sheet) return;
    if (activeLibCard && activeLibCard !== cardEl) activeLibCard.classList.remove('card-active');
    activeLibCard = cardEl || null;
    if (cardEl) cardEl.classList.add('card-active');
    const imgEl = document.getElementById('quick-sheet-img');
    const sourceEl = document.getElementById('quick-sheet-source');
if (item.source) {
    sourceEl.textContent = item.source;
    sourceEl.classList.remove('hidden');
    const imgUrl = safeHttpUrl(getImageSourceUrl(item));
    sourceEl.classList.toggle('has-link', !!imgUrl);
    sourceEl.onclick = imgUrl ? () => window.open(imgUrl, '_blank', 'noopener,noreferrer') : null;
    if (imgUrl) sourceEl.insertAdjacentHTML('beforeend', ' <i class="fa-solid fa-arrow-up-right-from-square"></i>');
} else {
    sourceEl.classList.add('hidden');
}
    const placeholderEl = document.getElementById('quick-sheet-img-placeholder');
    const nameEl = document.getElementById('quick-sheet-name');
    const subEl = document.getElementById('quick-sheet-sub');
    const detailBtn = document.getElementById('quick-sheet-detail-btn');
    const funFactBtn = document.getElementById('quick-sheet-funfact-btn');
    if (hasFlagImage(item)) {
        imgEl.src = item.flag;
        imgEl.classList.remove('hidden');
        if (placeholderEl) placeholderEl.classList.add('hidden');
    } else {
        imgEl.classList.add('hidden');
        if (placeholderEl) placeholderEl.classList.remove('hidden');
    }
    const parenMatch = item.name.match(/\(([^)]+)\)/);
    nameEl.textContent = parenMatch ? item.name.replace(/\s*\([^)]*\)/g, '').trim() : item.name;
    const subText = item.capital || item.years || item.year || (parenMatch ? parenMatch[1] : '') || '';
    subEl.textContent = subText || '–';
    subEl.classList.remove('hidden');
    detailBtn.onclick = () => { closeLibraryQuickSheet(); getFlagDetail(item.name, item.flag); };
    funFactBtn.onclick = () => { closeLibraryQuickSheet(); getFunFact(item.name); };
    sheet.classList.add('active');
    document.body.classList.add('modal-open');
}
function closeLibraryQuickSheet() {
    closeSheet(document.getElementById('library-quick-sheet'));
}
function releaseActiveLibCardIfAllClosed() {
    const quickSheet = document.getElementById('library-quick-sheet');
    const detailModal = document.getElementById('detail-modal');
    const funFactModal = document.getElementById('gemini-modal');
    const stillOpen = [quickSheet, detailModal, funFactModal].some(el => el && el.classList.contains('active'));
    if (!stillOpen && activeLibCard) {
        activeLibCard.classList.remove('card-active');
        activeLibCard = null;
    }
}
function initFlagOfTheDay() {
    const allFlags = [...officialCountries, ...subdivisions, ...territories, ...unofficial, ...historicalFlags, ...worldOrganizations].filter(hasFlagImage);
    if (allFlags.length === 0) return;
    const today = new Date();
    const dateSeed = today.getFullYear().toString() + (today.getMonth() + 1).toString() + today.getDate().toString();
    
    let hash = 0;
    for (let i = 0; i < dateSeed.length; i++) {
        hash = ((hash << 5) - hash) + dateSeed.charCodeAt(i);
        hash |= 0;
    }
    const index = Math.abs(hash) % allFlags.length;
    const dailyFlag = allFlags[index];
    const imgEl = document.getElementById('fotd-img');
    const nameEl = document.getElementById('fotd-name');
    const btnEl = document.getElementById('fotd-fun-fact-btn');
    const containerEl = document.getElementById('fotd-container');
    if (dailyFlag) {
        if (nameEl) nameEl.textContent = dailyFlag.name;
        if (imgEl) {
            imgEl.style.opacity = '0';
            if (containerEl) containerEl.classList.add('animate-pulse');
            imgEl.src = dailyFlag.image || dailyFlag.flag; 
            imgEl.onload = () => { imgEl.style.opacity = '1'; if (containerEl) containerEl.classList.remove('animate-pulse'); };
            imgEl.onerror = () => { if (containerEl) containerEl.classList.remove('animate-pulse'); };
        }
        if (btnEl) btnEl.onclick = (e) => { e.preventDefault(); getFunFact(dailyFlag.name); };
    }
}
function initDailyChallengeBanner() {
    const badge = document.getElementById('daily-done-badge');
    const sub   = document.getElementById('daily-banner-sub');
    const isDone = localStorage.getItem('flagx-daily-date') === new Date().toDateString();
    const lang = settings.language;
    if (badge) badge.classList.toggle('hidden', !isDone);
    if (sub) sub.textContent = isDone
        ? (lang === 'id' ? 'Sudah dimainkan hari ini! Besok ada soal baru.' : 'Completed! Come back tomorrow for new flags.')
        : (lang === 'id' ? '10 soal · Sama untuk semua orang hari ini' : '10 flags · Same for everyone today');
}
// ============================================================================
// 12. QUIZ ENGINE
// ============================================================================
function renderHomeQuickExplore() {
    const wrap = document.getElementById('home-quick-explore');
    const section = document.getElementById('home-quick-explore-section');
    if (!wrap) return;
    const ids = getCarouselIds('flagx-category-history', LIBRARY_CATEGORY_DEFS.map(c => c.id));
    wrap.innerHTML = '';
    if (section) section.style.display = ids.length === 0 ? 'none' : '';
    if (ids.length === 0) return;
    ids.forEach(id => {
        const item = LIBRARY_CATEGORY_DEFS.find(c => c.id === id);
        if (!item) return;
        const chip = document.createElement('button');
        chip.className = 'carousel-chip w-full aspect-square flex flex-col items-center justify-center gap-1.5 rounded-2xl py-2';
        chip.style.background = 'var(--card-bg-color)';
        chip.style.border = '1px solid var(--card-border-color)';
        chip.innerHTML = `
            <i class="fa-solid ${item.icon} text-lg" style="color:${accentColors[item.id] || 'var(--home-library-accent)'};"></i>
            <span class="text-[10px] font-bold leading-tight text-center px-1">${translations[settings.language]['lib_'+item.id+'_title']}</span>`;
        chip.onclick = item.action;
        wrap.appendChild(chip);
    });
}
// --- Registri mode kuis ---
// 7 mode dasar: tersedia dua arah (Flag → Name dan Name → Flag) lewat bottom sheet.
const QUIZ_BASE_MODES = [
    { id: 'classic',  param: 'classic',      icon: 'fa-globe' },
    { id: 'continent', param: 'continent',   icon: 'fa-map', pickContinent: true },
    { id: 'capital',  param: 'capitalGuess', icon: 'fa-building-columns' },
    { id: 'year',     param: 'yearGuess',    icon: 'fa-calendar-days' },
    { id: 'time',     param: 'timeAttack',   icon: 'fa-stopwatch' },
    { id: 'survival', param: 'survival',     icon: 'fa-heart-pulse' },
    { id: 'combo',    param: 'combo',        icon: 'fa-bomb' }
];
// Mode tambahan: kartu sendiri di layar Quiz Modes
const QUIZ_EXTRA_MODES = [
    { id: 'tf',    param: 'trueFalse',   icon: 'fa-circle-check' },
    { id: 'blur',  param: 'blurReveal',  icon: 'fa-eye' },
    { id: 'sub',   param: 'subdivision', icon: 'fa-building-flag', pickCountry: true },
    { id: 'odd',   param: 'oddOneOut',   icon: 'fa-puzzle-piece' }
];
// Dua kategori besar. Isi bottom sheet-nya = QUIZ_BASE_MODES; yang beda hanya arah jawabannya.
const QUIZ_CATEGORY_DEFS = [
    { id: 'f2n', reverse: false, icon: 'fa-flag' },
    { id: 'n2f', reverse: true,  icon: 'fa-table-cells-large' }
];
let pendingQuizReverse = false; // arah yang dipilih sebelum masuk layar pilih benua
let pendingShowdownScope = 'subdivisions'; // 'subdivisions' | 'territories'

// Kunci carousel "terakhir dimainkan": 'classic' (Flag→Name), 'n2f:classic' (Name→Flag), atau id mode tambahan
function quizVisitKey(param, reverse) {
    const base = QUIZ_BASE_MODES.find(m => m.param === param);
    if (base) return reverse ? `n2f:${base.id}` : base.id;
    const extra = QUIZ_EXTRA_MODES.find(m => m.param === param);
    return extra ? extra.id : null;
}
function launchQuizMode(def, reverse) {
    pendingQuizReverse = !!reverse;
    if (def.pickContinent) showScreen('continent-clash-screen');
    else if (def.pickCountry) openShowdownScopeSheet();
    else requestStartQuiz(def.param, null, { reverse: !!reverse });
}
function quizModeDesc(def, reverse) {
    const t = translations[settings.language];
    return (reverse && t[`mode_${def.id}_desc_n2f`]) || t[`mode_${def.id}_desc`] || '';
}

function renderQuizModesCarousel() {
    const carousel = document.getElementById('quiz-modes-carousel');
    if (!carousel) return;
    carousel.innerHTML = '';
    const t = translations[settings.language];
    const entries = [
        ...QUIZ_BASE_MODES.map(def => ({ key: def.id, def, reverse: false })),
        ...QUIZ_BASE_MODES.map(def => ({ key: `n2f:${def.id}`, def, reverse: true })),
        ...QUIZ_EXTRA_MODES.map(def => ({ key: def.id, def, reverse: false, extra: true }))
    ];
    const ids = getCarouselIds('flagx-mode-history', entries.map(e => e.key));
    carousel.style.display = ids.length === 0 ? 'none' : 'flex';
    ids.forEach(key => {
        const entry = entries.find(e => e.key === key);
        if (!entry) return;
        const { def, reverse, extra } = entry;
        const chip = document.createElement('button');
        chip.className = 'carousel-chip flex-shrink-0 flex flex-col items-center justify-center gap-1 w-24 h-24 rounded-2xl';
        chip.style.background = 'var(--card-bg-color)';
        chip.style.border = '1px solid var(--card-border-color)';
        chip.innerHTML = `
            <i class="fa-solid ${def.icon} text-xl" style="color:${accentColors[def.id] || 'var(--primary-color)'};"></i>
            <span class="text-[11px] font-bold leading-tight text-center px-1"></span>
            ${extra ? '' : '<span class="chip-dir"></span>'}`;
        chip.querySelector('span').textContent = t[`mode_${def.id}_title`];
        const dirEl = chip.querySelector('.chip-dir');
        if (dirEl) dirEl.textContent = reverse ? t.dirN2F : t.dirF2N;
        chip.onclick = () => launchQuizMode(def, reverse);
        carousel.appendChild(chip);
    });
}

function renderQuizModes() {
    const cats = document.getElementById('quiz-categories');
    const extras = document.getElementById('quiz-extra-modes');
    if (!cats || !extras) return;
    const t = translations[settings.language];
    renderQuizModesCarousel();

    cats.innerHTML = '';
    QUIZ_CATEGORY_DEFS.forEach(cat => {
        const card = document.createElement('div');
        card.className = 'card accent-card p-4 rounded-lg text-left flex flex-col justify-between';
        card.style.setProperty('--card-accent', accentColors[cat.id] || '');
        card.innerHTML = `
            <div>
                <h3 class="font-bold text-lg flex items-center"><i class="fa-solid ${cat.icon} fa-fw mr-3 accent-icon"></i>${t['mode_' + cat.id + '_title']}</h3>
                <p class="text-sm text-subtle pl-9">${t['mode_' + cat.id + '_desc']}</p>
            </div>
            <div class="mt-4"><button class="btn btn-view-outline w-full py-2 flex items-center justify-center gap-2"><span data-translate-key="viewBtn">${t.viewBtn}</span><i class="fa-solid fa-chevron-right text-xs"></i></button></div>`;
        card.querySelector('button').onclick = () => openQuizVariantSheet(cat.id);
        cats.appendChild(card);
    });

    extras.innerHTML = '';
    QUIZ_EXTRA_MODES.forEach(mode => {
        const card = document.createElement('div');
        card.className = 'card accent-card p-4 rounded-lg text-left flex flex-col justify-between';
        card.style.setProperty('--card-accent', accentColors[mode.id] || '');
        card.innerHTML = `
            <div>
                <h3 class="font-bold text-lg flex items-center"><i class="fa-solid ${mode.icon} fa-fw mr-3 accent-icon"></i>${t['mode_' + mode.id + '_title']}</h3>
                <p class="text-sm text-subtle pl-9">${t['mode_' + mode.id + '_desc']}</p>
            </div>
            <div class="mt-4"><button class="btn btn-primary w-full py-2 flex items-center justify-center gap-2"><i class="fa-solid fa-play text-xs"></i><span data-translate-key="playQuizBtn">${t.playQuizBtn}</span></button></div>`;
        card.querySelector('button').onclick = () => launchQuizMode(mode, false);
        extras.appendChild(card);
    });
}

// --- Bottom sheet generik (dipakai daftar 7 kuis & pilihan cakupan Region Showdown) ---
// rows: [{ icon, accent, title, desc, onClick }]
function openQuizSheet(title, sub, rows) {
    const sheet = document.getElementById('quiz-variant-sheet');
    const list = document.getElementById('quiz-variant-list');
    if (!sheet || !list) return;
    document.getElementById('quiz-variant-title').textContent = title;
    document.getElementById('quiz-variant-sub').textContent = sub;
    list.innerHTML = '';
    rows.forEach(r => {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'quiz-variant-row';
        row.style.setProperty('--card-accent', r.accent || '');
        row.innerHTML = `
            <span class="quiz-variant-icon"><i class="fa-solid ${r.icon}"></i></span>
            <span class="quiz-variant-text"><span class="quiz-variant-name"></span><span class="quiz-variant-desc"></span></span>
            <span class="quiz-variant-go"><i class="fa-solid fa-play"></i></span>`;
        row.querySelector('.quiz-variant-name').textContent = r.title;
        row.querySelector('.quiz-variant-desc').textContent = r.desc;
        if (r.soon) {
            row.disabled = true;
            row.classList.add('is-soon');
            const go = row.querySelector('.quiz-variant-go');
            go.className = 'quiz-variant-soon';
            go.textContent = r.soonLabel || 'Soon';
        } else {
            row.onclick = () => { closeSheet(sheet); r.onClick(); };
        }
        list.appendChild(row);
    });
    list.scrollTop = 0;
    sheet.classList.add('active');
    document.body.classList.add('modal-open');
}
function openQuizVariantSheet(catId) {
    const cat = QUIZ_CATEGORY_DEFS.find(c => c.id === catId);
    if (!cat) return;
    const t = translations[settings.language];
    openQuizSheet(t['mode_' + cat.id + '_title'], t['mode_' + cat.id + '_desc'], QUIZ_BASE_MODES.map(def => ({
        icon: def.icon,
        accent: accentColors[def.id],
        title: t['mode_' + def.id + '_title'],
        desc: quizModeDesc(def, cat.reverse),
        onClick: () => launchQuizMode(def, cat.reverse)
    })));
}

// --- Region Showdown: pilih cakupan (Subdivisions / Territories), lalu pilih negara ---
function renderShowdownSelector() {
    const pools = showdownPools[pendingShowdownScope] || {};
    renderSelectorScreen('subdivision-clash-screen', Object.keys(pools).sort(), (country) => requestStartQuiz('subdivision', `${pendingShowdownScope}:${country}`));
}
// --- Subdivisions Library: pilih level administratif (Level 2 & 3+ tampil "Soon" sampai datanya ada) ---
// Data bendera cukup diberi `level: 2` / `level: 3` di subdivisions.js; tanpa `level` dianggap Level 1.
const ADMIN_LEVELS = [
    { level: 1, icon: 'fa-building-flag' },
    { level: 2, icon: 'fa-city' },
    { level: 3, icon: 'fa-house-chimney' }   // Level 3 ke bawah
];
const matchesAdminLevel = (item, level) =>
    level >= 3 ? (item.level || 1) >= 3 : (item.level || 1) === level;
function openAdminLevelSheet(country) {
    const t = translations[settings.language];
    openQuizSheet(country, t.adminLevelSheetSub, ADMIN_LEVELS.map(l => ({
        icon: l.icon,
        accent: accentColors.subdivisions,
        title: t['adminLevel' + l.level],
        desc: t['adminLevel' + l.level + 'Desc'],
        soon: !subdivisions.some(s => s.country === country && matchesAdminLevel(s, l.level)),
        soonLabel: t.comingSoon,
        onClick: () => showLibrary('subdivisions', country, l.level)
    })));
}
function openShowdownScopeSheet() {
    const t = translations[settings.language];
    const scopes = [
        { scope: 'subdivisions', icon: 'fa-building-flag', accent: accentColors.subdivisions, title: t.lib_subdivisions_title, desc: t.showdown_sub_desc },
        { scope: 'territories', icon: 'fa-signs-post', accent: accentColors.territories, title: t.lib_territories_title, desc: t.lib_territories_desc }
    ];
    openQuizSheet(t.mode_sub_title, t.showdownScopeSub, scopes.map(s => ({
        ...s,
        onClick: () => { pendingShowdownScope = s.scope; renderShowdownSelector(); showScreen('subdivision-clash-screen'); }
    })));
}

function startQuiz(mode, subMode = null, opts = {}) {
    if (mode === 'daily') { startDailyChallenge(); return; }
    { const visitKey = quizVisitKey(mode, !!opts.reverse); if (visitKey) recordModeVisit(visitKey); }
    currentQuiz = {
        ...currentQuiz, mode: mode, lastMode: mode, lastSubMode: subMode, score: 0, questionNumber: 0, 
        timeLeft: 0, lives: mode === 'survival' ? 3 : (mode === 'combo' ? 1 : 999), correctCount: 0, wrongCount: 0, 
        timeoutCount: 0, responseTimes: [], questionStartTime: null, missedFlags: [], comboStreak: 0,
        reverse: !!opts.reverse, skill: SKILL_PROFILES[settings.skill] ? settings.skill : 'casual', flagChoice: false, tfAnswer: null, oddInfo: null, loadingPaused: false, subPool: null
    };
    pickPrefetch = null;
    const shuffle = (array) => [...array].sort(() => 0.5 - Math.random());
    switch (mode) {
        case 'classic': currentQuiz.dataset = shuffle(skillTargets(officialCountries.filter(hasFlagImage))); currentQuiz.totalQuestions = 20; break;
        case 'continent': currentQuiz.dataset = shuffle(skillTargets((continentFlags[subMode] || []).filter(hasFlagImage))); currentQuiz.totalQuestions = 20; break;
        case 'capitalGuess': currentQuiz.dataset = shuffle(skillTargets(currentQuiz.reverse ? officialCountries.filter(isReverseCapitalTarget) : capitalGuessData.filter(hasFlagImage))); currentQuiz.totalQuestions = 20; break;
        case 'yearGuess': currentQuiz.dataset = shuffle(historicalFlags.filter(hasFlagImage)); currentQuiz.totalQuestions = 20; break;
        case 'timeAttack': currentQuiz.dataset = shuffle(skillTargets(generalFlagPool)); currentQuiz.totalQuestions = Infinity; currentQuiz.timeLeft = 60; break;
        case 'survival': currentQuiz.dataset = shuffle(skillTargets(generalFlagPool)); currentQuiz.totalQuestions = 30; break;
        case 'trueFalse': case 'blurReveal': currentQuiz.dataset = shuffle(skillTargets(officialCountries.filter(isPickableFlag))); currentQuiz.totalQuestions = 20; break;
        case 'oddOneOut': currentQuiz.dataset = shuffle(skillTargets(officialCountries.filter(f => isPickableFlag(f) && !ODD_EXCLUDED.has(f.name)))); currentQuiz.totalQuestions = 20; break;
        case 'subdivision': { const sep = String(subMode).indexOf(':'); const scope = sep > -1 ? String(subMode).slice(0, sep) : 'subdivisions'; const country = sep > -1 ? String(subMode).slice(sep + 1) : subMode; const pool = (showdownPools[scope] || {})[country] || []; currentQuiz.subPool = pool; currentQuiz.dataset = shuffle(pool); currentQuiz.totalQuestions = Math.min(20, pool.length); break; }
        case 'combo': currentQuiz.dataset = shuffle([...officialCountries, ...subdivisions]); currentQuiz.totalQuestions = Infinity; currentQuiz.timeLeft = 90; break;
    }
        // Baru + benua kecil: stok bendera populer bisa < 20, jadi jumlah soal ikut menyesuaikan
    if (Number.isFinite(currentQuiz.totalQuestions)) currentQuiz.totalQuestions = Math.min(currentQuiz.totalQuestions, currentQuiz.dataset.length);
    const scoreEl = document.getElementById('score');
    if (scoreEl) scoreEl.textContent = "0";
    const timerEl = document.getElementById('timer');
    const hasTimer = currentQuiz.timeLeft > 0;
    if (timerEl) { timerEl.textContent = currentQuiz.timeLeft; }
    // Timer bar reset
    const timerBarWrapper = document.getElementById('timer-bar-wrapper');
    const timerBarFill = document.getElementById('timer-bar-fill');    
    if (timerBarWrapper) timerBarWrapper.classList.toggle('hidden', !hasTimer);
    setTimerInactive(!hasTimer);
    if (timerBarFill && hasTimer) {
        timerBarFill.style.transition = 'none';
        timerBarFill.style.width = '100%';
        timerBarFill.style.background = 'var(--success-color)';
    }
    if (hasTimer) { setTimerRing(100, 0); startTimer(); }
    renderQuizStreak();
    renderQuizLives();
    powerUp5050Remaining = POWERUP_5050_MAX_USES;
    showScreen('quiz-screen');
    loadQuestion();
}
// --- DAILY CHALLENGE ---
function seededRandom(seed) {
    let s = seed;
    return function() {
        s = (s * 1664525 + 1013904223) & 0xFFFFFFFF;
        return (s >>> 0) / 0xFFFFFFFF;
    };
}
function getDailyQuestions() {
    const t = new Date();
    const seed = t.getFullYear() * 10000 + (t.getMonth() + 1) * 100 + t.getDate();
    const rand = seededRandom(seed);
    const pool = officialCountries.filter(hasFlagImage);
    const selected = []; const used = new Set();
    while (selected.length < 10) {
        const idx = Math.floor(rand() * pool.length);
        if (!used.has(idx)) { used.add(idx); selected.push(pool[idx]); }
    }
    return selected;
}
function startDailyChallenge() {
    const todayStr = new Date().toDateString();
    if (localStorage.getItem('flagx-daily-date') === todayStr) {
        showToast(translations[settings.language].dailyCompleted || '✅ Already completed today!');
        return;
    }
    currentQuiz = {
        ...currentQuiz, mode: 'classic', lastMode: 'daily', lastSubMode: null, reverse: false, skill: 'casual', flagChoice: false, loadingPaused: false,
        score: 0, questionNumber: 0, timeLeft: 0, lives: 999,
        missedFlags: [], comboStreak: 0,
        dataset: getDailyQuestions(), totalQuestions: 10,
        correctCount: 0, wrongCount: 0, timeoutCount: 0,
        responseTimes: [], questionStartTime: null
    };
    const scoreEl = document.getElementById('score');
    if (scoreEl) scoreEl.textContent = '0';
    const timerBarWrapper = document.getElementById('timer-bar-wrapper');
    if (timerBarWrapper) timerBarWrapper.classList.add('hidden');
    setTimerInactive(true);
    renderQuizStreak();
    renderQuizLives();
    powerUp5050Remaining = POWERUP_5050_MAX_USES;
    showScreen('quiz-screen');
    loadQuestion();
}
function startBookmarkQuiz(quizType = 'flag', dryRun = false) {
    const b = loadBookmarks();
    if (b.size === 0) { showToast(translations[settings.language].noBookmarksMsg || 'No bookmarks yet!'); return; }
    const allFlags = [...officialCountries, ...subdivisions, ...territories, ...unofficial, ...historicalFlags, ...worldOrganizations];
    const bookmarkedData = allFlags.filter(f => b.has(f.name));
    // distractorSource: dipakai sebagai opsi teks ibu kota (tidak butuh gambar)
    // pool: subset yang benar-benar punya gambar — hanya ini yang boleh jadi soal
    const distractorSource = quizType === 'capital' ? bookmarkedData.filter(f => f.capital) : bookmarkedData;
    const pool = distractorSource.filter(hasFlagImage);
    if (pool.length < 4) {
        const msg = quizType === 'capital' ? translations[settings.language].notEnoughBookmarksCapital : translations[settings.language].notEnoughBookmarks;
        showToast(msg || 'Add at least 4 bookmarked flags to start a quiz.');
        return;
    }
    if (dryRun) return true; // hanya cek apakah bookmark cukup (dipakai sebelum membuka sheet)    
    currentQuiz = { 
        ...currentQuiz, mode: quizType === 'capital' ? 'capitalGuess' : 'classic', lastMode: 'bookmarks', lastSubMode: null, reverse: false, skill: 'casual', flagChoice: false, loadingPaused: false,
        bookmarkQuizType: quizType, score: 0, questionNumber: 0, 
        timeLeft: 0, lives: 999, missedFlags: [], comboStreak: 0, dataset: [...pool].sort(() => 0.5 - Math.random()), 
        bookmarkedPool: [...distractorSource], totalQuestions: Math.min(pool.length, 20),
        correctCount: 0, wrongCount: 0, timeoutCount: 0, responseTimes: [], questionStartTime: null 
    };
    
    const scoreEl = document.getElementById('score');
    if (scoreEl) scoreEl.textContent = '0';
    const timerBarWrapper = document.getElementById('timer-bar-wrapper');
    if (timerBarWrapper) timerBarWrapper.classList.add('hidden');
    setTimerInactive(true);
    renderQuizStreak();
    renderQuizLives();
    powerUp5050Remaining = POWERUP_5050_MAX_USES;
    showScreen('quiz-screen');
    loadQuestion();
}
function openBookmarkQuizTypeModal() {
    const modal = document.getElementById('bookmark-quiz-type-modal');
    if (modal) { modal.classList.add('active'); document.body.classList.add('modal-open'); }
}
function closeBookmarkQuizTypeModal() {
    closeSheet(document.getElementById('bookmark-quiz-type-modal'));
}
function selectBookmarkQuizType(quizType) {
    closeBookmarkQuizTypeModal();
    requestStartBookmarkQuiz(quizType);
}
// Teks modal Unofficial per sub-status (Unadopted / Proposed / Hypothetical / Reconstructed).
// Status kosong / tak dikenal -> teks umum (unofficialModalText). Kunci: unofficialModalText_<status huruf kecil>.
function getUnofficialNoteText(status) {
    const lang = settings.language;
    const key = 'unofficialModalText_' + String(status || '').toLowerCase().replace(/[^a-z]/g, '');
    const pack = translations[lang] || translations.en;
    return pack[key] || translations.en[key] || pack.unofficialModalText || translations.en.unofficialModalText;
}
function safeHttpUrl(url) {
    if (!url) return null;
    try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.href : null; }
    catch (e) { return null; }
}
// sourceUrl manual > otomatis dari URL gambar Wikimedia / Fandom (Vexillology Wiki, dll.)
function getImageSourceUrl(item) {
    if (item.sourceUrl) return Array.isArray(item.sourceUrl) ? item.sourceUrl[0] : item.sourceUrl;
    const url = String(item.flag || '');

    // Wikimedia Commons / Wikipedia
    let m = url.match(/^https:\/\/(?:upload|thumb)\.wikimedia\.org\/wikipedia\/(commons|en)\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/?#]+)/);
    if (m) return `https://${m[1] === 'commons' ? 'commons.wikimedia' : 'en.wikipedia'}.org/wiki/File:${m[2]}`;

    // Fandom: static.wikia.nocookie.net/{nama-wiki}/images/9/90/{File}.jpeg/960px-...
    m = url.match(/^https:\/\/static\.wikia\.nocookie\.net\/([a-z0-9-]+)\/images\/[0-9a-f]\/[0-9a-f]{2}\/([^/?#]+)/i);
    if (m) return `https://${m[1]}.fandom.com/wiki/File:${m[2]}`;

    return null;
}
// string / array -> daftar URL http(s) yang valid, tanpa duplikat
const toUrlList = (v) => [...new Set((Array.isArray(v) ? v : [v]).map(safeHttpUrl).filter(Boolean))];

function renderUnofficialSources(item) {
    const box = document.getElementById('unofficial-info-modal-sources');
    if (!box) return;
    box.innerHTML = '';
    const t = translations[settings.language] || translations.en;

    const manualImg = toUrlList(item.sourceUrl);
    const groups = [
        ['unofficialSrcStatus', toUrlList(item.statusUrl)],
        ['unofficialSrcImage', manualImg.length ? manualImg : toUrlList(getImageSourceUrl(item))]
    ];

    let shown = 0;
    groups.forEach(([key, urls]) => {
        if (!urls.length) return;
        const row = document.createElement('div');
        row.className = 'src-row';
        const label = document.createElement('strong');
        label.textContent = t[key] || translations.en[key];
        row.appendChild(label);
        urls.forEach(url => {
            const a = document.createElement('a');
            a.className = 'src-link';
            a.href = url;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            a.innerHTML = '<span class="src-link-text"></span><i class="fa-solid fa-arrow-up-right-from-square"></i>';
            a.querySelector('.src-link-text').textContent = url;
            row.appendChild(a);
        });
        box.appendChild(row);
        shown++;
    });
    box.classList.toggle('hidden', !shown);
}
function openUnofficialInfoModal(itemOrStatus) {
    const modal = document.getElementById('unofficial-info-modal');
    if (!modal) return;
    const item = (itemOrStatus && typeof itemOrStatus === 'object') ? itemOrStatus : { status: itemOrStatus };
    const body = document.getElementById('unofficial-info-modal-text');
    if (body) body.textContent = getUnofficialNoteText(item.status);
    renderUnofficialSources(item);
    modal.classList.add('active');
    document.body.classList.add('modal-open');
}
function closeUnofficialInfoModal() {
    document.getElementById('unofficial-info-modal')?.classList.remove('active');
    document.body.classList.remove('modal-open');
}
function updateQuestionCounter() { 
    const el = document.getElementById('question-counter'); 
    if(el) el.textContent = currentQuiz.totalQuestions !== Infinity ? `${currentQuiz.questionNumber} / ${currentQuiz.totalQuestions}` : `Q: ${currentQuiz.questionNumber}`; 
}
function startTimer() {
    clearInterval(currentQuiz.timerId);
    const timerEl = document.getElementById('timer');
    const timerBarFill = document.getElementById('timer-bar-fill');
    const maxTime = currentQuiz.timeLeft;
    if (timerEl) {
        timerEl.textContent = currentQuiz.timeLeft;
        currentQuiz.timerId = setInterval(() => {
            if (currentQuiz.loadingPaused) return;
            currentQuiz.timeLeft--;
            timerEl.textContent = currentQuiz.timeLeft;
            // Update visual bar
            if (timerBarFill) {
                const pct = (currentQuiz.timeLeft / maxTime) * 100;
                setTimerRing(pct, 1000);
                timerBarFill.style.transition = 'width 1s linear, background 0.5s ease';
                timerBarFill.style.width = `${pct}%`;
                if (pct > 60) timerBarFill.style.background = 'var(--success-color)';
                else if (pct > 25) timerBarFill.style.background = '#f59e0b';
                else timerBarFill.style.background = 'var(--error-color)';
            }
            if (currentQuiz.timeLeft <= 0) endQuiz();
        }, 1000);
    }
}
function getTypeNamePlaceholderKey(mode, item) {
    if (mode === 'capitalGuess') return 'typeCapitalPlaceholder';
    if (item && item.type === 'International Organization') return 'typeOrgPlaceholder';
    if (item && item.country && !item.years) return 'typeSubdivisionPlaceholder';
    return 'typeNamePlaceholder';
}
function loadQuestion() {
    if (currentQuiz.questionNumber >= currentQuiz.totalQuestions || currentQuiz.dataset.length === 0) { endQuiz(); return; }
    currentQuiz.questionNumber++;
    currentQuiz.questionStartTime = Date.now();
    questionToken++;
    clearQuestionTimer();
    currentQuiz.flagChoice = false; currentQuiz.tfAnswer = null; currentQuiz.oddInfo = null;
    // Timer per soal (True/False, Blur) baru aktif saat gambar siap; sebelum itu nonaktif
    if (currentQuiz.mode !== 'timeAttack' && currentQuiz.mode !== 'combo') setTimerInactive(true);
    updateQuestionCounter();
    powerUp5050Used = false;
    const powerupRow = document.getElementById('powerup-row');
    const fiftyBtn = document.getElementById('powerup-5050-btn');
        const is5050Locked = currentQuiz.skill === 'expert'; // Jago: 50:50 tetap tampil, tapi nonaktif (abu-abu)
    const eligible5050 = settings.difficulty >= 4 && !(settings.typeNameMode && !isChoiceOnlyMode(currentQuiz.mode)) && powerUp5050Remaining > 0 && currentQuiz.mode !== 'trueFalse' && !is5050Locked;
    const isDailyQuiz = currentQuiz.lastMode === 'daily'; // Daily Challenge: 50:50 selalu tampil, abu-abu kalau tidak bisa dipakai
    const show5050 = eligible5050 || is5050Locked || isDailyQuiz;
    const lock5050 = is5050Locked || (isDailyQuiz && !eligible5050);
    if (powerupRow) powerupRow.classList.toggle('hidden', !show5050);
    if (fiftyBtn) {
        fiftyBtn.classList.toggle('hidden', !show5050);
        fiftyBtn.disabled = lock5050;
        fiftyBtn.style.opacity = lock5050 ? '0.55' : '1';
        fiftyBtn.style.pointerEvents = lock5050 ? 'none' : 'auto';
        updatePowerup5050Label();
    }
    const progressWrapper = document.getElementById('quiz-progress-wrapper');
    const progressFill = document.getElementById('quiz-progress-fill');
    if (progressWrapper && progressFill) {
        if (currentQuiz.totalQuestions === Infinity) { progressWrapper.style.display = 'none'; } 
        else {
            progressWrapper.style.display = 'block';
            const percentage = ((currentQuiz.questionNumber - 1) / currentQuiz.totalQuestions) * 100;
            progressFill.style.width = `${percentage}%`;
        }
    }
    const optionsContainer = document.getElementById('options-container');
    const typeNameContainer = document.getElementById('type-name-input-container');
    const typeNameInput = document.getElementById('type-name-input');
    const typeNameFeedback = document.getElementById('type-name-feedback');
    const flagDisplayQuiz = document.getElementById('flag-display-quiz');
    
    const isTypeNameMode = settings.typeNameMode && !isChoiceOnlyMode(currentQuiz.mode);
    if (isTypeNameMode) {
        optionsContainer.className = 'hidden'; optionsContainer.innerHTML = '';
        if (typeNameContainer) typeNameContainer.classList.remove('hidden');
        
        const typeNameSubmitBtn = document.getElementById('type-name-submit');
        if (typeNameSubmitBtn) typeNameSubmitBtn.disabled = false;
        
        if (typeNameInput) { 
            typeNameInput.value = ''; typeNameInput.disabled = false;
            const mode = currentQuiz.mode;
            const dataset = currentQuiz.dataset;
            // Untuk mode combo, dataset ini statis/tidak pernah di-shift, jadi tidak relevan
            // untuk ditebak di sini — placeholder-nya diatur ulang secara akurat di loadComboQuestion().
            const nextItem = (mode !== 'combo' && dataset && dataset.length > 0) ? dataset[0] : null;
            const placeholderKey = getTypeNamePlaceholderKey(mode, nextItem);
            typeNameInput.placeholder = translations[settings.language][placeholderKey] || translations['en'][placeholderKey] || 'Type the answer...';
            typeNameInput.setAttribute('data-translate-key', placeholderKey);
            setTimeout(() => typeNameInput.focus(), 100); 
        }
        if (typeNameFeedback) typeNameFeedback.classList.add('hidden');
    } else {
        optionsContainer.className = `grid gap-4 grid-cols-2 ${settings.difficulty > 4 ? 'lg:grid-cols-3' : ''}`;
        optionsContainer.innerHTML = '';
        if (typeNameContainer) typeNameContainer.classList.add('hidden');
    }
    flagDisplayQuiz.innerHTML = '';
    if (currentQuiz.mode === 'combo') { if (currentQuiz.reverse) loadReverseComboQuestion(); else loadComboQuestion(); return; }
    
    const nextQuestion = currentQuiz.dataset.shift();
    const qMode = currentQuiz.mode;
    if (qMode === 'trueFalse') generateTrueFalseQuestion(nextQuestion);
    else if (qMode === 'blurReveal') generateBlurQuestion(nextQuestion);
    else if (qMode === 'oddOneOut') generateOddQuestion(nextQuestion);
    else if (currentQuiz.reverse) generatePickFlagQuestion(nextQuestion, qMode === 'capitalGuess' ? 'capital' : (qMode === 'yearGuess' ? 'year' : 'name'));
    else if (qMode === 'capitalGuess') generateCapitalQuestion(nextQuestion);
    else generateFlagQuestion(nextQuestion, qMode === 'yearGuess');
}
function loadComboQuestion() {
    const questionTypes = currentQuiz.skill === 'newbie' ? ['flag', 'capital'] : ['flag', 'capital', 'year'];
    const randomType = questionTypes[Math.floor(Math.random() * questionTypes.length)];
    if (settings.typeNameMode && randomType === 'year') {
        const optionsContainer = document.getElementById('options-container');
        const typeNameContainer = document.getElementById('type-name-input-container');
        if (optionsContainer) { optionsContainer.className = `grid gap-4 grid-cols-2`; optionsContainer.innerHTML = ''; optionsContainer.style.display = ''; }
        if (typeNameContainer) typeNameContainer.classList.add('hidden');
    }
    if (settings.typeNameMode && randomType === 'capital') {
        const optionsContainer = document.getElementById('options-container');
        const typeNameContainer = document.getElementById('type-name-input-container');
        const typeNameInput = document.getElementById('type-name-input');
        if (optionsContainer) { optionsContainer.className = 'hidden'; optionsContainer.innerHTML = ''; }
        if (typeNameContainer) typeNameContainer.classList.remove('hidden');
        if (typeNameInput) {
            typeNameInput.value = ''; typeNameInput.disabled = false;
            typeNameInput.placeholder = translations[settings.language].typeCapitalPlaceholder || 'Type the capital city...';
            setTimeout(() => typeNameInput.focus(), 100);
        }
        const typeNameSubmitBtn = document.getElementById('type-name-submit');
        if (typeNameSubmitBtn) typeNameSubmitBtn.disabled = false;
        const typeNameFeedback = document.getElementById('type-name-feedback');
        if (typeNameFeedback) typeNameFeedback.classList.add('hidden');
    }
    switch(randomType) {
        case 'capital': generateCapitalQuestion(skillTargets(comboCapitalPool.filter(hasFlagImage)).sort(() => 0.5 - Math.random())[0]); break;
        case 'year': generateFlagQuestion(historicalFlags.filter(hasFlagImage).sort(() => 0.5 - Math.random())[0], true); break;
        default: {
            const item = [...skillTargets(masterFlagPool)].sort(() => 0.5 - Math.random())[0];
            if (settings.typeNameMode) {
                const typeNameInput = document.getElementById('type-name-input');
                const placeholderKey = getTypeNamePlaceholderKey('combo', item);
                if (typeNameInput) typeNameInput.placeholder = translations[settings.language][placeholderKey] || translations['en'][placeholderKey] || 'Type the answer...';
            }
            generateFlagQuestion(item);
            break;
        }
    }
}
function generateCapitalQuestion(targetData) {
    const quizPromptEl = document.getElementById('quiz-prompt');
    const flagDisplayQuiz = document.getElementById('flag-display-quiz');
    const optionsContainer = document.getElementById('options-container');
    currentQuiz.correctAnswer = targetData;
    quizPromptEl.dataset.translateKey = 'quizPromptGuessCapital';
    quizPromptEl.dataset.countryName = currentQuiz.correctAnswer.name;
    quizPromptEl.textContent = translations[settings.language].quizPromptGuessCapital.replace('{countryName}', currentQuiz.correctAnswer.name);
    flagDisplayQuiz.innerHTML = `<img src="${currentQuiz.correctAnswer.flag}" alt="Flag" class="flag-img mx-auto" loading="lazy" />`;
    if (settings.typeNameMode) return;
    let options = [currentQuiz.correctAnswer.capital];
    let capitalSourcePool;
    if (currentQuiz.lastMode === 'bookmarks' && currentQuiz.bookmarkedPool) {
        const bkCaps = currentQuiz.bookmarkedPool.filter(c => c.capital && c.capital !== currentQuiz.correctAnswer.capital);
        capitalSourcePool = bkCaps.length >= settings.difficulty - 1 ? bkCaps : capitalGuessData.filter(c => c.capital !== currentQuiz.correctAnswer.capital);
    } else if (currentQuiz.mode === 'combo') {
        capitalSourcePool = comboCapitalPool.filter(c => c.capital !== currentQuiz.correctAnswer.capital);
    } else {
        capitalSourcePool = capitalGuessData.filter(c => c.capital !== currentQuiz.correctAnswer.capital);
    }
    capitalSourcePool = skillNarrow(capitalSourcePool); // Baru: ibu kota pengecoh dari negara populer
    options.push(...pickCapitalDistractors(currentQuiz.correctAnswer, capitalSourcePool, settings.difficulty - 1));
    
    options.sort(() => 0.5 - Math.random()).forEach(capitalName => {
        const button = document.createElement('button');
        button.textContent = capitalName;
        button.className = 'option-btn btn w-full btn-secondary py-3 px-4';
        button.onclick = () => checkAnswer(capitalName);
        optionsContainer.appendChild(button);
    });
}
function generateFlagQuestion(targetData, isYear = false, similar = false) {
    const quizPromptEl = document.getElementById('quiz-prompt');
    const flagDisplayQuiz = document.getElementById('flag-display-quiz');
    const optionsContainer = document.getElementById('options-container');
    const answerKey = isYear ? 'years' : 'name';
    
    currentQuiz.correctAnswer = targetData;
    quizPromptEl.dataset.translateKey = isYear ? 'quizPromptYear' : 'quizPromptFlag';
    quizPromptEl.textContent = translations[settings.language][quizPromptEl.dataset.translateKey];
    flagDisplayQuiz.innerHTML = `<img src="${currentQuiz.correctAnswer.flag}" alt="Flag" class="flag-img mx-auto" loading="lazy" />`;
    
    let options = [currentQuiz.correctAnswer];
// SESUDAH
    let globalPool;
    if (isYear) {
        // Year Guess: selalu dari historical
        globalPool = historicalFlags;
    } else if (currentQuiz.lastMode === 'bookmarks' && currentQuiz.bookmarkedPool) {
        globalPool = currentQuiz.bookmarkedPool;
    } else if (currentQuiz.mode === 'subdivision' && currentQuiz.subPool) {
        globalPool = currentQuiz.subPool; // opsi dibatasi ke negara yang dipilih
    } else if (currentQuiz.mode === 'continent') {
        // Opsi jawaban dibatasi ke benua yang sedang dipilih, bukan seluruh dunia
        globalPool = continentFlags[currentQuiz.lastSubMode] || officialCountries;
    } else if (currentQuiz.mode === 'classic' || currentQuiz.lastMode === 'daily') {
        // Mode ini HANYA boleh official countries
        globalPool = officialCountries;
    } else {
        // Survival, Combo, dll → deteksi via PROPERTI targetData (bukan nama)
        // Tiap sumber data punya properti unik sehingga tidak bisa collision:
        // - officialCountries: punya .region/.subRegion, TIDAK punya .type
        // - subdivisions/territories: punya .type (misal "States", "Provinces")
        // - unofficial: punya .type = "Unofficial"
        // - historicalFlags: SATU-SATUNYA yang punya .years
        // - worldOrganizations: punya .type = "International Organization"
        if (targetData.type === 'International Organization') globalPool = worldOrganizations;
        else if (targetData.years)                            globalPool = historicalFlags;
        else if (targetData.type === 'Unofficial')           globalPool = unofficial;
        else if (targetData.type)                            globalPool = [...subdivisions, ...territories];
        else                                                 globalPool = officialCountries;
    }
    const level = pickLevel();
    const need = settings.difficulty - 1;
    if (!isYear) globalPool = skillNarrow(globalPool); // Baru: opsi hanya dari negara populer
    let picks = null;
    if (isYear) {
        // Year Guess, Hard: pilihan tahun berdekatan (tidak tumpang tindih dengan jawaban)
        if (level === 3) picks = pickYearDistractors(targetData, historicalFlags, need, true);
    } else if (
        similar ||                                                                      // Blur Reveal (Normal & Hard)
        (targetData.subRegion && REGION_SIMILAR_MODES.has(currentQuiz.mode)) ||         // Classic: negara sekawasan, semua level
        (isRegionItem(targetData) && currentQuiz.mode !== 'subdivision')                // Subdivisi/wilayah: semua level (Easy = sekawasan, Normal+ = negara asal dulu)
    ) {
        picks = pickFlagDistractors(targetData, globalPool, need);
    }
    if (picks) options.push(...picks);
    // Sisa slot (dan semua mode lain): acak seperti biasa
    const fillPool = globalPool
        .filter(item => item.name !== currentQuiz.correctAnswer.name && !options.some(o => o[answerKey] === item[answerKey]))
        .sort(() => 0.5 - Math.random());
    while (options.length < settings.difficulty && fillPool.length > 0) options.push(fillPool.shift());
    if (!isYear) topUpOptions(options);
    options = options.filter(opt => opt && typeof opt[answerKey] === 'string' && opt[answerKey].trim() !== '');
    if (settings.typeNameMode && !isYear) return;
    
    options.sort(() => 0.5 - Math.random()).forEach(option => {
        const button = document.createElement('button');
        button.textContent = option[answerKey] || "????";
        button.className = 'option-btn btn w-full btn-secondary py-3 px-4';
        button.onclick = () => checkAnswer(option);
        optionsContainer.appendChild(button);
    });
}
// ============================================================================
// 12B. ENGINE TAMBAHAN: Name → Flag, True/False, Blur Reveal, Odd One Out, Subdivision Showdown
// ============================================================================
let questionToken = 0;               // naik tiap soal baru / kuis berakhir; membatalkan proses async yang sudah basi
const brokenFlagUrls = new Set();    // gambar yang gagal dimuat (hanya selama sesi ini)
const flagPreloadCache = new Map();  // url -> Promise<boolean>
let pickPrefetch = null;             // { key, target, promise }: opsi soal berikutnya yang disiapkan lebih awal

// Mode yang jawabannya dipilih (bukan diketik) -> Input Mode tidak berlaku
function isChoiceOnlyMode(mode, reverse = currentQuiz.reverse) {
    return mode === 'yearGuess' || mode === 'trueFalse' || mode === 'oddOneOut' || !!reverse;
}
const isPickableFlag = (f) => hasFlagImage(f) && !brokenFlagUrls.has(f.flag);
const itemKey = (item) => item.years ? `${item.name}|${item.years}` : item.name; // nama historis tidak unik, tahunnya yang membedakan
const officialByName = new Map(officialCountries.map(c => [c.name, c]));
const pickLevel = () => settings.difficulty <= 2 ? 1 : (settings.difficulty <= 4 ? 2 : 3); // 1 Easy, 2 Normal, 3 Hard
// Mode yang options negara resminya dipilih berdasarkan kedekatan region / bendera mirip di SEMUA level.
// Semua mode berbendera negara resmi harus ada di sini. Kalau ada mode baru, tambahkan juga di sini.
const REGION_SIMILAR_MODES = new Set(['classic', 'continent', 'capitalGuess', 'timeAttack', 'survival', 'trueFalse', 'blurReveal', 'combo']);
// Subdivisi / wilayah: punya negara & tipe, bukan bendera historis / tidak resmi / organisasi
const isRegionItem = (f) => !!(f && f.country && f.type && !f.years && f.type !== 'Unofficial' && f.type !== 'International Organization');

// ---- Kelompok geografis: dasar "sewilayah" untuk negara, subdivisi, dan wilayah ----
// Subdivisi/wilayah tidak punya subRegion sendiri -> pinjam dari negara induknya.
// Nama negara di subdivisions/territories memakai singkatan, jadi dipetakan ke nama resmi.
const COUNTRY_ALIAS = { UK: 'United Kingdom', USA: 'United States' };
// Wilayah seberang laut (Guam, Polinesia Prancis, Falkland, dst.) ditandai `remote: true` di data:
// letaknya jauh dari negara induk, jadi TIDAK ikut kelompok induknya.
const geoParent = (f) => f.remote ? null : (f.subRegion ? f : (officialByName.get(COUNTRY_ALIAS[f.country] || f.country) || null));
// Daftar kandidat dari yang paling dekat ke yang paling luas: cluster (Amerika) -> subRegion -> region.
// Negara resmi hanya dibandingkan dengan negara resmi; subdivisi/wilayah dengan sesamanya.
function geoNeighborLists(target, pool) {
    const t = geoParent(target);
    if (!t) return [];
    const kind = !!target.subRegion;
    return ['cluster', 'subRegion', 'region']
        .filter(k => t[k])
        .map(k => pool.filter(f => !!f.subRegion === kind && (geoParent(f) || {})[k] === t[k]));
}
const capitalCounts = officialCountries.reduce((m, c) => m.set(c.capital, (m.get(c.capital) || 0) + 1), new Map());
const isReverseCapitalTarget = (f) => isPickableFlag(f) && !!f.capital && capitalCounts.get(f.capital) === 1; // ibu kota kembar = jawaban ganda, dibuang

// ---- Region Showdown: negara dengan >= 8 bendera per cakupan (subdivisi / wilayah) ----
// Semua bendera dipakai (termasuk yang Unofficial); hanya yang tanpa gambar dan gambar kembar yang dibuang.
function buildShowdownPools(grouped) {
    const pools = {};
    Object.entries(grouped).forEach(([country, list]) => {
        const seen = new Set();
        const pool = list.filter(f => {
            if (!hasFlagImage(f) || seen.has(f.flag)) return false;
            seen.add(f.flag);
            return true;
        });
        if (pool.length >= 8) pools[country] = pool;
    });
    return pools;
}
const showdownPools = { subdivisions: buildShowdownPools(groupDataByCountry(subdivisions.filter(s => (s.level || 1) === 1))), territories: buildShowdownPools(territoryFlags) };

// ---- Kelompok bendera nasional yang mirip secara visual ----
// Nama harus sama persis dengan `name` di officialCountries.js.
//
// ATURAN:
// - Semua anggota SATU kelompok dianggap saling mirip ("klaster").
//   Masukkan negara ke klaster hanya kalau SEMUA anggotanya memang mirip satu sama lain.
//   Kalau hanya sebagian yang mirip, pecah jadi pasangan atau klaster kecil.
// - Satu negara boleh ada di banyak klaster (kemiripannya digabung / union).
// - Tiap soal mengambil maksimal 3 bendera mirip secara acak (take(lookalikes, 3)).
//   Negara yang punya tepat 3 yang mirip -> ketiganya SELALU muncul.
//   Negara yang punya lebih dari 3 -> dipilih acak, jadi variasi lebih banyak.

const PICK_SIMILAR_GROUPS = [
    // ========== MERAH-PUTIH / DUA WARNA SEDERHANA ==========
    ['Indonesia', 'Monaco', 'Poland'],
    ['Indonesia', 'Monaco', 'Singapore'],
    ['Qatar', 'Bahrain'],
    ['Austria', 'Latvia', 'Lebanon'],
    ['Peru', 'Canada', 'Lebanon'],
    ['Austria', 'Peru'],
    ['Switzerland', 'Tonga', 'Denmark'],
    ['Georgia', 'Malta'],

    // ========== BIRU-PUTIH-MERAH ==========
    ['Netherlands', 'Luxembourg', 'Russia', 'France', 'Paraguay'],
    ['Russia', 'Slovakia', 'Slovenia', 'Serbia', 'Croatia'],
    ['Czech Republic', 'Slovakia'],
    ['Thailand', 'Costa Rica'],

    // ========== BIRU-KUNING-MERAH VERTIKAL ==========
    // Masing-masing tepat 3 yang mirip -> Romania selalu bertemu Chad, Moldova, Andorra.
    // Mau Belgium ikut? Tambah ['Belgium', 'Romania'] (tapi Chad jadi tidak selalu muncul).
    ['Romania', 'Chad', 'Moldova', 'Andorra'],

    // ========== HIJAU-PUTIH-MERAH ==========
    ['Italy', 'Mexico', 'Hungary', 'Bulgaria', 'Iran'],
    ['Tajikistan', 'Hungary', 'Bulgaria'],
    ['Madagascar', 'Hungary', 'Bulgaria'],
    ['Equatorial Guinea', 'Iran', 'Bulgaria'],
    ['Oman', 'United Arab Emirates'],

    // ========== ORANYE-PUTIH-HIJAU ==========
    ['Ireland', "Côte D'Ivoire (Ivory Coast)", 'Niger', 'India'],
    ['Italy', 'Ireland'],
    ['Nigeria', 'Ireland'],
    ['Nigeria', 'Pakistan'],

    // ========== PAN-AFRIKA (HIJAU-KUNING-MERAH) ==========
    ['Mali', 'Guinea', 'Senegal', 'Cameroon'],
    ['Ghana', 'Ethiopia', 'Bolivia', 'Lithuania'],
    ['Myanmar', 'Lithuania', 'Ghana'],
    ['Ethiopia', 'Mali'],
    ['Ghana', 'Senegal'],
    ['Ghana', 'Cameroon'],
    ['Ghana', 'Burkina Faso'],
    ['Burkina Faso', 'Togo'],
    ['Togo', 'Benin'],
    ['Benin', 'Guinea-Bissau'],
    ['Guinea-Bissau', 'Ghana'],
    ['Guinea-Bissau', 'Senegal'],
    ['Guinea-Bissau', 'São Tomé and Príncipe'],
    ['Congo Republic', 'Cameroon'],

    // ========== BIRU-KUNING-HIJAU / BIRU-PUTIH-HIJAU ==========
    ['Gabon', 'Rwanda'],
    ['Gabon', 'Sierra Leone'],
    ['Sierra Leone', 'Lesotho'],

    // ========== HITAM-MERAH-HIJAU / HITAM-KUNING-MERAH ==========
    ['Kenya', 'Malawi', 'Libya', 'South Sudan'],
    ['Sudan', 'Libya'],
    ['Germany', 'Belgium', 'Uganda'],
    ['South Africa', 'South Sudan'],
    ['Mozambique', 'Zimbabwe', 'South Sudan'],
    ['Angola', 'Mozambique'],

    // ========== WARNA PAN-ARAB ==========
    ['Yemen', 'Egypt', 'Iraq', 'Sudan'],
    ['Jordan', 'Palestine', 'Sudan', 'Syria'],      // Syria = bendera baru (hijau-putih-hitam)
    ['Kuwait', 'United Arab Emirates', 'Palestine'],
    ['Afghanistan', 'Saudi Arabia'],                // sama-sama tulisan syahadat
    ['Saudi Arabia', 'Pakistan'],

    // ========== BULAN SABIT & BINTANG ==========
    ['Türkiye', 'Tunisia', 'Singapore'],
    ['Tunisia', 'Algeria'],
    ['Algeria', 'Pakistan', 'Mauritania'],
    ['Pakistan', 'Maldives'],
    ['Maldives', 'Mauritania'],
    ['Azerbaijan', 'Türkiye'],
    ['Azerbaijan', 'Uzbekistan'],
    ['Turkmenistan', 'Pakistan'],

    // ========== MERAH DENGAN BINTANG KUNING ==========
    ['Vietnam', 'China', 'Morocco'],

    // ========== LINGKARAN DI TENGAH / MERAH-BIRU-MERAH ==========
    ['Japan', 'Bangladesh', 'Palau', 'Laos'],
    ['Mongolia', 'Laos', 'Cambodia'],

    // ========== SALIB NORDIK ==========
    ['Denmark', 'Norway', 'Sweden', 'Finland', 'Iceland'],

    // ========== BIRU-KUNING / BIRU MUDA POLOS ==========
    ['Ukraine', 'Sweden', 'Barbados'],
    ['Kazakhstan', 'Ukraine'],
    ['Kazakhstan', 'Palau', 'Micronesia', 'Somalia'],
    ['Micronesia', 'Marshall Islands'],
    ['Nauru', 'Marshall Islands'],

    // ========== BIRU-PUTIH-BIRU / BIRU MUDA-PUTIH ==========
    ['El Salvador', 'Nicaragua', 'Honduras', 'Argentina'],
    ['Guatemala', 'Argentina', 'El Salvador'],
    ['Argentina', 'Uruguay'],
    ['Greece', 'Uruguay'],
    ['Greece', 'Israel'],
    ['Honduras', 'Israel'],
    ['Estonia', 'Botswana'],

    // ========== KUNING-BIRU-MERAH / MERAH-KUNING-HIJAU BERLAMBANG ==========
    ['Colombia', 'Ecuador', 'Venezuela'],
    ['Bolivia', 'Ecuador'],

    // ========== BLUE ENSIGN / GARIS + KANTON ==========
    ['Australia', 'New Zealand', 'Fiji', 'Tuvalu'],
    ['United States', 'Liberia', 'Malaysia'],
    ['Samoa', 'Australia'],
    ['Samoa', 'Taiwan'],
    ['Samoa', 'Tonga'],

    // ========== DIAGONAL / Y / PITA MIRING ==========
    ['Tanzania', 'Saint Kitts and Nevis', 'Trinidad and Tobago'],
    ['Tanzania', 'Solomon Islands'],
    ['Guyana', 'Saint Kitts and Nevis'],
    ['South Africa', 'Vanuatu', 'Namibia'],
    ['Seychelles', 'Namibia'],
    ['Seychelles', 'South Africa'],
    ['Papua New Guinea', 'Vanuatu'],
    ['Papua New Guinea', 'Solomon Islands'],

    // ========== SEGITIGA DI SISI TIANG ==========
    ['Czech Republic', 'Philippines', 'Cuba'],
    ['Cuba', 'Chile'],
    ['Panama', 'Chile'],
    ['Timor Leste (East Timor)', 'Philippines'],
    ['Comoros', 'Djibouti', 'Eritrea'],

    // ========== BIRU-MERAH BERLAMBANG ==========
    ['Liechtenstein', 'Haiti'],
    ['Haiti', 'Belize'],
    ['Haiti', 'Dominican Republic'],
    ['Dominican Republic', 'Panama'],

    // ========== MERAH BERLAMBANG (BALKAN / IBERIA) ==========
    ['Albania', 'Montenegro', 'North Macedonia'],
    ['Portugal', 'Spain']
];

// Cek ejaan otomatis: nama yang tidak ada di officialCountries.js akan muncul di console.
// (Tanpa ini, nama yang salah ketik diabaikan diam-diam.) Boleh dihapus kalau sudah yakin.
PICK_SIMILAR_GROUPS.flat().forEach(n => {
    if (!officialByName.has(n)) console.warn('[PICK_SIMILAR_GROUPS] nama tidak ditemukan:', n);
});

const pickSimilarIndex = (() => {
    const idx = new Map();
    PICK_SIMILAR_GROUPS.forEach(group => group.forEach(name => {
        if (!idx.has(name)) idx.set(name, new Set());
        group.forEach(other => { if (other !== name) idx.get(name).add(other); });
    }));
    return idx;
})();

// Odd One Out: negara lintas-benua dikeluarkan supaya jawabannya tidak bisa diperdebatkan
const ODD_EXCLUDED = new Set(['Russia', 'Türkiye', 'Kazakhstan', 'Georgia', 'Armenia', 'Azerbaijan', 'Cyprus', 'Egypt', 'Indonesia']);
const ODD_REGIONS = ['Asia', 'Europe', 'Africa', 'Americas', 'Oceania'];
const ODD_COUNTS = { 1: 3, 2: 4, 3: 6 };
const REGION_LABELS = {
    en: { Asia: 'Asia', Europe: 'Europe', Africa: 'Africa', Americas: 'the Americas', Oceania: 'Oceania' },
    id: { Asia: 'Asia', Europe: 'Eropa', Africa: 'Afrika', Americas: 'Benua Amerika', Oceania: 'Oseania' }
};
const regionLabel = (r) => (REGION_LABELS[settings.language] || REGION_LABELS.en)[r] || r;

// Batas waktu per soal (detik) menurut level
const TF_SECONDS = { 1: 8, 2: 6, 3: 4 };
const BLUR_SECONDS = { 1: 12, 2: 10, 3: 8 };

// Pool kecil (organisasi dunia, bendera tidak resmi, bookmark sedikit): tambal dari negara resmi
// supaya jumlah opsi tetap sama dengan kesulitan (2 / 4 / 6).
function topUpOptions(options) {
    if (options.length >= settings.difficulty) return options;
    const extra = fisherYates(skillNarrow(officialCountries).filter(f =>
        isPickableFlag(f) && !options.some(o => o.name === f.name || o.flag === f.flag)));
    while (options.length < settings.difficulty && extra.length > 0) options.push(extra.shift());
    return options;
}

// ---------------------------------------------------------------- util umum
function fisherYates(arr) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}
// "Côte D'Ivoire (Ivory Coast)" -> { main: "Côte D'Ivoire", extra: "Ivory Coast" }
function splitCountryName(name) {
    const m = String(name).match(/^(.*?)\s*\(([^)]+)\)\s*$/);
    return m ? { main: m[1].trim(), extra: m[2].trim() } : { main: String(name), extra: '' };
}
// true = aman dipakai, false = pasti rusak (404 dll). Timeout / offline dianggap "belum tahu" (true).
function preloadFlagImage(url, timeoutMs = 8000) {
    if (flagPreloadCache.has(url)) return flagPreloadCache.get(url);
    const promise = new Promise(resolve => {
        const img = new Image();
        let finished = false;
        const finish = (ok) => { if (finished) return; finished = true; clearTimeout(timer); resolve(ok); };
        const timer = setTimeout(() => finish(true), timeoutMs);
        img.onload = () => finish(true);
        img.onerror = () => {
            if (!navigator.onLine) { flagPreloadCache.delete(url); finish(true); }
            else finish(false);
        };
        img.src = url;
    });
    flagPreloadCache.set(url, promise);
    return promise;
}
// Preload semua gambar opsi. Ada yang rusak -> tandai & bangun ulang opsi. Bendera soal sendiri rusak -> null (soal dilewati).
async function buildVerifiedOptions(build, target) {
    for (let attempt = 0; attempt < 3; attempt++) {
        const options = build();
        const results = await Promise.all(options.map(o => preloadFlagImage(o.flag)));
        let allOk = true;
        results.forEach((ok, i) => { if (!ok) { brokenFlagUrls.add(options[i].flag); allOk = false; } });
        if (allOk) return options;
        if (target && brokenFlagUrls.has(target.flag)) return null;
    }
    return null;
}
// Jalankan cb setelah gambar siap (timer baru mulai saat itu), kecuali soalnya sudah basi
function onFlagReady(img, token, cb) {
    const go = () => { if (token === questionToken) cb(); };
    if (img.complete && img.naturalWidth) go();
    else { img.addEventListener('load', go, { once: true }); img.addEventListener('error', go, { once: true }); }
}

// ---------------------------------------------------------------- timer per soal (True/False, Blur Reveal)
let qTimerHandle = null;
let qTimerState = null;
// Mengembalikan sisa waktu sebagai pecahan 0..1 (dipakai untuk bonus XP Blur Reveal)
function clearQuestionTimer() {
    if (qTimerHandle) { clearInterval(qTimerHandle); qTimerHandle = null; }
    let frac = 0;
    if (qTimerState) {
        frac = Math.min(1, Math.max(0, (qTimerState.deadline - Date.now()) / qTimerState.duration));
        qTimerState = null;
    }
    return frac;
}
// Cincin hitung mundur di sekeliling angka (menggantikan bar horizontal yang mirip bar progres kuis)
const TIMER_RING_C = 119.38; // keliling lingkaran r=19
function setTimerRing(pct, smoothMs = 100) {
    const fill = document.getElementById('timer-ring-fill');
    if (!fill) return;
    const p = Math.min(100, Math.max(0, pct));
    fill.style.transition = smoothMs ? `stroke-dashoffset ${smoothMs}ms linear, stroke 0.3s ease` : 'none';
    fill.style.strokeDashoffset = String(TIMER_RING_C * (1 - p / 100));
    fill.style.stroke = p > 60 ? 'var(--success-color)' : (p > 25 ? '#f59e0b' : 'var(--error-color)');
    const ring = document.getElementById('timer-ring');
    if (ring) ring.classList.toggle('is-danger', p > 0 && p <= 25);
}
// Timer nonaktif = abu-abu, tampil "–", dan dipastikan tidak ada hitungan yang berjalan
function setTimerInactive(inactive) {
    const ring = document.getElementById('timer-ring');
    if (!ring) return;
    ring.classList.toggle('is-inactive', inactive);
    if (!inactive) return;
    ring.classList.remove('is-danger');
    const label = document.getElementById('timer');
    if (label) label.textContent = '–';
    clearInterval(currentQuiz.timerId);   // timer global (Time Attack / Combo)
    currentQuiz.timerId = null;
    clearQuestionTimer();                 // timer per soal (True/False, Blur)
}
function startQuestionTimer(seconds, onTimeout) {
    clearQuestionTimer();
    const label = document.getElementById('timer');
    setTimerInactive(false);
    qTimerState = { deadline: Date.now() + seconds * 1000, duration: seconds * 1000 };
    if (label) label.textContent = seconds;
    setTimerRing(100, 0);
    qTimerHandle = setInterval(() => {
        const left = qTimerState.deadline - Date.now();
        const pct = Math.max(0, (left / qTimerState.duration) * 100);
        if (label) label.textContent = Math.max(0, Math.ceil(left / 1000));
        setTimerRing(pct, 100);
        if (left <= 0) { clearQuestionTimer(); onTimeout(); }
    }, 100);
}

// ============================================================================
// 12C. LEVEL (Baru / Lumayan / Jago) + QUIZ SETUP SHEET
// ----------------------------------------------------------------------------
// Dua sumbu yang sengaja dipisah:
//   - Level      -> ISI soal   : bendera mana yang muncul dan siapa pengecohnya.
//   - Difficulty -> FORMAT soal: jumlah opsi atau batas waktu.
// Jadi "Baru + Hard" valid: 6 opsi, tapi semuanya negara populer dengan pengecoh acak.
//
// Sheet muncul saat kuis dimulai dari MENU (requestStartQuiz). Play Again, Daily Challenge,
// dan restore hasil memanggil startQuiz() langsung, jadi memakai pilihan terakhir tanpa sheet.
// Level disalin ke currentQuiz.skill saat kuis mulai, jadi engine tidak membaca settings
// secara langsung dan Daily / Bookmarks bisa dikunci ke 'casual' (tidak kena Baru).
//
// Lumayan dan Jago saat ini isinya sama; bedanya hanya preset difficulty. Kalau nanti
// Jago mau dibuat lebih ketat (mis. lebih banyak bendera mirip), cukup tambah properti di
// SKILL_PROFILES dan baca lewat currentQuiz.skill, tanpa menyentuh sheet.
// ============================================================================
const SKILL_PROFILES = {
    newbie: { icon: 'fa-seedling', difficulty: 2 },
    casual: { icon: 'fa-compass',  difficulty: 4 },
    expert: { icon: 'fa-crown',    difficulty: 6 }
};
const DIFFICULTY_LEVELS = [2, 4, 6];

// Mode yang isinya dipengaruhi Level Baru. Tidak termasuk: Year Guess (bendera historis) dan
// Region Showdown (subdivisi / wilayah) karena keduanya tidak punya konsep "populer".
const SKILL_AWARE_MODES = new Set(['classic', 'continent', 'capitalGuess', 'timeAttack', 'survival', 'combo', 'trueFalse', 'blurReveal', 'oddOneOut']);

// Negara populer untuk Level Baru. Nama harus sama persis dengan `name` di officialCountries.js.
const POPULAR_FLAG_NAMES = new Set([
    // Asia
    'China', 'Japan', 'South Korea', 'North Korea', 'India', 'Indonesia', 'Thailand', 'Vietnam', 'Philippines',
    'Malaysia', 'Singapore', 'Pakistan', 'Saudi Arabia', 'Israel', 'Türkiye', 'United Arab Emirates',
    // Eropa
    'United Kingdom', 'France', 'Germany', 'Italy', 'Spain', 'Portugal', 'Netherlands', 'Belgium', 'Switzerland',
    'Austria', 'Sweden', 'Norway', 'Denmark', 'Finland', 'Ireland', 'Poland', 'Greece', 'Russia', 'Ukraine',
    // Afrika
    'Egypt', 'South Africa', 'Nigeria', 'Kenya', 'Ethiopia', 'Morocco', 'Ghana', 'Algeria',
    // Amerika
    'United States', 'Canada', 'Mexico', 'Cuba', 'Jamaica', 'Brazil', 'Argentina', 'Colombia', 'Chile', 'Peru', 'Venezuela',
    // Oseania
    'Australia', 'New Zealand', 'Fiji', 'Papua New Guinea'
]);
// Kalau stok populer sebuah daftar kurang dari ini (mis. Oseania hanya 4), Baru memakai daftar
// penuh. Dengan begitu mode Hard (6 opsi) tidak kehabisan pengecoh.
const MIN_POPULAR_STOCK = 8;
POPULAR_FLAG_NAMES.forEach(n => { if (!officialByName.has(n)) console.warn('[POPULAR_FLAG_NAMES] nama tidak ditemukan:', n); });

const isPopularOfficial = (f) => !!(f && f.subRegion && POPULAR_FLAG_NAMES.has(f.name));
const popularStock = (list) => list.filter(isPopularOfficial).length;
// Persempit daftar ke negara populer bila kuis ini Level Baru dan stoknya cukup. Daftar yang
// bukan negara resmi (historis, subdivisi, dst.) otomatis lolos tanpa perubahan.
function skillNarrow(list) {
    if (currentQuiz.skill !== 'newbie') return list;
    const narrowed = list.filter(isPopularOfficial);
    return narrowed.length >= MIN_POPULAR_STOCK ? narrowed : list;
}

// Jago: hanya ~60% bendera populer yang ikut jadi SOAL. Pengecoh tidak disentuh.
const EXPERT_POPULAR_KEEP = 0.6;
function expertTrim(list) {
    const popular = list.filter(isPopularOfficial);
    const keep = new Set(fisherYates(popular).slice(0, Math.round(popular.length * EXPERT_POPULAR_KEEP)));
    return list.filter(f => !isPopularOfficial(f) || keep.has(f));
}
// Pemilih daftar SOAL: Baru = persempit, Jago = kurangi populer, Lumayan = apa adanya
function skillTargets(list) {
    if (currentQuiz.skill === 'expert') return expertTrim(list);
    return skillNarrow(list);
}
// Jago + Hard: bonus XP di semua mode. Ditambahkan ke pengali streak (bukan dikali), jadi streak 30 hari maksimal 2,25x.
const EXPERT_HARD_XP_BONUS = 0.25;
function getExpertXpBonus() {
    return (currentQuiz.skill === 'expert' && settings.difficulty >= 6) ? EXPERT_HARD_XP_BONUS : 0;
}
// Catatan kecil di Settings -> sekarang di sheet: apa yang diatur difficulty pada tiap mode
const DIFF_INFO_KEYS = { trueFalse: 'diffInfoTrueFalse', blurReveal: 'diffInfoBlur', oddOneOut: 'diffInfoOdd' };
const OPTION_COUNTS = { 1: 2, 2: 4, 3: 6 }; // jumlah opsi Easy / Normal / Hard

let quizSetup = null; // state sementara sheet; baru ditulis ke settings saat tombol Mulai ditekan

function quizSetupModeLabel(mode, reverse) {
    const t = translations[settings.language];
    const def = [...QUIZ_BASE_MODES, ...QUIZ_EXTRA_MODES].find(d => d.param === mode);
    if (!def) return '';
    const isBase = QUIZ_BASE_MODES.includes(def);
    return t['mode_' + def.id + '_title'] + (isBase ? ' · ' + (reverse ? t.dirN2F : t.dirF2N) : '');
}

// Gerbang kuis dari menu: buka sheet dulu, kuis benar-benar mulai saat tombol Mulai ditekan.
function requestStartQuiz(mode, subMode = null, opts = {}) {
    const reverse = !!opts.reverse;
    openQuizSetupSheet({
        mode, reverse,
        label: quizSetupModeLabel(mode, reverse),
        // Continent Clash + Baru: benua kecil (Oseania, Amerika) kekurangan stok populer
        continentThin: mode === 'continent' && popularStock(continentFlags[subMode] || []) < MIN_POPULAR_STOCK,
        onStart: () => startQuiz(mode, subMode, opts)
    });
}
function requestStartBookmarkQuiz(quizType) {
	if (!startBookmarkQuiz(quizType, true)) return; // bookmark kurang -> toast muncul, sheet tidak dibuka  
    openQuizSetupSheet({
        mode: quizType === 'capital' ? 'capitalGuess' : 'classic',
        reverse: false,
        skillLocked: true,   // Level dikunci: Bookmark selalu 'casual' (soalnya dari bookmark pemain sendiri, bukan kumpulan populer; juga tanpa bonus Jago)
        label: translations[settings.language].lib_bookmarks_title,
        onStart: () => startBookmarkQuiz(quizType)
    });
}
function playAgain(last) {
    if (last.lastMode === 'bookmarks') requestStartBookmarkQuiz(last.bookmarkQuizType);
    else if (last.lastMode === 'daily') startQuiz('daily');   // tetap seperti semula (tidak bisa diulang)
    else requestStartQuiz(last.lastMode, last.lastSubMode, { reverse: !!last.reverse });
}
function openQuizSetupSheet(cfg) {
    const sheet = document.getElementById('quiz-setup-sheet');
    if (!sheet) { cfg.onStart(); return; }
    const level = calculateLevel(parseInt(localStorage.getItem('flagx-totalscore') || 0));
    quizSetup = {
        ...cfg,
        skillApplies: cfg.skillApplies ?? SKILL_AWARE_MODES.has(cfg.mode),
        choiceOnly: isChoiceOnlyMode(cfg.mode, cfg.reverse), // jawaban dipilih, bukan diketik
        inputUnlocked: level >= 10,
        skill: cfg.skillLocked ? 'casual' : (SKILL_PROFILES[settings.skill] ? settings.skill : 'casual'),
        difficulty: DIFFICULTY_LEVELS.includes(settings.difficulty) ? settings.difficulty : 4,
        typeName: !!settings.typeNameMode,
        diffTouched: false // sudah diubah manual? kalau ya, ganti Level tidak menimpa difficulty lagi
    };
    syncQuizSetupUI();
    const body = document.getElementById('quiz-setup-body');
    if (body) body.scrollTop = 0;
    sheet.classList.remove('closing');
    sheet.classList.add('active');
    document.body.classList.add('modal-open');
}

function setSetupNote(id, text) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('hidden', !text);
}

function syncQuizSetupUI() {
    const q = quizSetup;
    const sheet = document.getElementById('quiz-setup-sheet');
    if (!q || !sheet) return;
    const T = (key) => translations[settings.language][key] || translations.en[key] || '';
    const inputEnabled = q.inputUnlocked && !q.choiceOnly;
    const typedActive = inputEnabled && q.typeName;

    const sub = document.getElementById('quiz-setup-sub');
    if (sub) { sub.textContent = q.label || ''; sub.classList.toggle('hidden', !q.label); }

    sheet.querySelectorAll('[data-setup="skill"]').forEach(b => {
        b.classList.toggle('active', b.dataset.value === q.skill);
        b.disabled = !!q.skillLocked; // Level terkunci -> kartu redup & tidak bisa diklik (sama seperti Difficulty saat Input Mode aktif)
    });
    sheet.querySelectorAll('[data-setup="difficulty"]').forEach(b => {
        b.classList.toggle('active', Number(b.dataset.value) === q.difficulty);
        b.disabled = typedActive; // Input Mode aktif -> opsi tidak ada, difficulty tidak berlaku
    });
    const toggle = document.getElementById('setup-input-toggle');
    if (toggle) {
        toggle.classList.toggle('is-on', typedActive);
        toggle.disabled = !inputEnabled;
        toggle.setAttribute('aria-pressed', String(typedActive));
    }

    // Level
    let skillNote = '';
    if (q.skillLocked) skillNote = T('setupSkillNoteLocked');
    else if (!q.skillApplies) skillNote = T('setupSkillNoteNA');
    else if (q.skill === 'newbie') skillNote = q.continentThin ? T('setupSkillNoteThin') : T('setupSkillNoteNewbie');
        else if (q.skill === 'expert') skillNote = T('setupSkillNoteExpert');
    else skillNote = T('setupSkillNoteCasual');
    // Bonus XP Jago + Hard (angkanya ikut EXPERT_HARD_XP_BONUS; Bookmark tidak dapat bonus)
    if (q.skill === 'expert' && q.difficulty >= 6 && q.xpBonus !== false) {
        skillNote += ' ' + T('setupSkillNoteBonus').replace('{pct}', Math.round(EXPERT_HARD_XP_BONUS * 100));
    }
    setSetupNote('setup-skill-note', skillNote);

    // Difficulty
    let diffNote;
    if (typedActive) {
        diffNote = T('diffDisabledHint');
    } else {
        const values = ({ trueFalse: TF_SECONDS, blurReveal: BLUR_SECONDS, oddOneOut: ODD_COUNTS })[q.mode] || OPTION_COUNTS;
        diffNote = T(DIFF_INFO_KEYS[q.mode] || 'diffInfoOptions').replace('{values}', Object.values(values).join(' / '));
    }
    setSetupNote('setup-diff-note', diffNote);

    // Input Mode
    let inputNote = '';
    if (!q.inputUnlocked) inputNote = T('inputModeLocked');
    else if (q.choiceOnly) inputNote = T(q.mode === 'yearGuess' ? 'yearInputDisabledHint' : 'choiceInputDisabledHint');
    setSetupNote('setup-input-note', inputNote);
}

function handleQuizSetupClick(e) {
    const btn = e.target.closest('[data-setup]');
    const q = quizSetup;
    if (!btn || !q || btn.disabled) return;
    const kind = btn.dataset.setup;
    if (kind === 'skill') {
        q.skill = btn.dataset.value;
        // Level menyorot difficulty yang cocok (Baru -> Easy, Lumayan -> Normal, Jago -> Hard),
        // kecuali pemain sudah memilih difficulty sendiri di sheet ini.
        if (!q.diffTouched) q.difficulty = SKILL_PROFILES[q.skill].difficulty;
    } else if (kind === 'difficulty') {
        q.difficulty = Number(btn.dataset.value);
        q.diffTouched = true;
    } else if (kind === 'input') {
        q.typeName = !q.typeName;
    }
    syncQuizSetupUI();
}

function confirmQuizSetup() {
    const q = quizSetup;
    if (!q) return; // tap ganda pada tombol Mulai
    if (!q.skillLocked) settings.skill = q.skill; // Level terkunci (Bookmark): jangan timpa Level pilihan pemain
    settings.difficulty = q.difficulty;
    // Kalau toggle tidak bisa dipakai (Lv < 10 atau mode pilihan-saja), jangan timpa preferensi tersimpan
    if (q.inputUnlocked && !q.choiceOnly) settings.typeNameMode = q.typeName;
    localStorage.setItem('flagx-settings', JSON.stringify(settings));
    const start = q.onStart;
    quizSetup = null;
    closeSheet(document.getElementById('quiz-setup-sheet'));
    start();
}

// ---------------------------------------------------------------- distraktor & pool
// ---- Tahun bendera historis ----
// Mengerti format: "1926–1928", "1914", "221–206 BC", "202 BC–9 AD; 25–220 AD",
// "~2nd cent. BCE–3rd cent. CE", "2021–present", "1949–1990 (Flag: 1949–1959)", "November 1889"
const yearSpanCache = new Map();
function parseYearSpan(raw) {
    const key = String(raw || '');
    if (yearSpanCache.has(key)) return yearSpanCache.get(key);
    let s = key;
    const flagPart = s.match(/\(Flag:\s*([^)]+)\)/i);          // kalau ada "(Flag: a–b)", pakai periode benderanya
    s = flagPart ? flagPart[1] : s.replace(/\([^)]*\)/g, ' ');
    s = s.replace(/present/gi, String(new Date().getFullYear()));
    const toks = [];
    const re = /(\d+)(?:st|nd|rd|th)?s?\s*(cent(?:ury|\.)?)?\s*(BCE|BC|CE|AD)?/gi;
    let m;
    while ((m = re.exec(s)) !== null) {
        let v = parseInt(m[1], 10);
        if (m[2]) v = v * 100 - 50;                              // "2nd cent." -> tengah abad
        toks.push({ v, era: m[3] ? (/^b/i.test(m[3]) ? 'BC' : 'AD') : null });
    }
    // Angka tanpa era ikut era di sebelah kanannya: "221–206 BC" -> keduanya SM, "37 BC–668" -> 668 M
    let carry = null;
    for (let i = toks.length - 1; i >= 0; i--) {
        const t = toks[i];
        if (t.era) { carry = t.era; continue; }
        const next = toks[i + 1];
        t.era = (carry === 'BC' && next && t.v >= next.v) ? 'BC' : 'AD';
    }
    const vals = toks.map(t => t.era === 'BC' ? -t.v : t.v);
    const span = vals.length ? { lo: Math.min(...vals), hi: Math.max(...vals), mid: (Math.min(...vals) + Math.max(...vals)) / 2 } : null;
    yearSpanCache.set(key, span);
    return span;
}

// Pilih bendera historis dari tahun yang berdekatan dengan target.
// textMode = true  : opsi berupa TEKS tahun (Flag -> Name). Tahun yang tumpang tindih / kembar dengan jawaban dihindari,
//                    supaya tidak ada dua jawaban yang sama-sama benar.
// textMode = false : opsi berupa GAMBAR (Name -> Flag). Maksimal 2 bendera per negara supaya tidak didominasi satu negara.
function pickYearDistractors(target, pool, need, textMode = false) {
    const ts = parseYearSpan(target.years);
    if (!ts) return [];                                          // tahun tak terbaca -> pemanggil mengisi acak
    const cands = [];
    pool.forEach(f => {
        if (!f.years || itemKey(f) === itemKey(target)) return;
        if (textMode ? f.years === target.years : (!isPickableFlag(f) || f.flag === target.flag)) return;
        const fs = parseYearSpan(f.years);
        if (!fs) return;
        cands.push({ f, d: Math.abs(fs.mid - ts.mid), overlap: fs.lo <= ts.hi && ts.lo <= fs.hi });
    });
    // ambil yang terdekat, lalu acak di dalam kelompok itu supaya soal yang sama tidak selalu berisi opsi yang sama
    const nearest = (list) => fisherYates(list.sort((a, b) => a.d - b.d).slice(0, Math.max(need * 3, 8)));
    const ordered = textMode
        ? [...nearest(cands.filter(c => !c.overlap)), ...nearest(cands.filter(c => c.overlap))]
        : nearest(cands);
    const chosen = [];
    const usedYears = new Set([target.years]);
    const usedUrls = new Set([target.flag]);
    const perCountry = new Map();
    for (const { f } of ordered) {
        if (chosen.length >= need) break;
        if (textMode ? usedYears.has(f.years) : usedUrls.has(f.flag)) continue;
        const n = perCountry.get(f.country) || 0;
        if (!textMode && n >= 2) continue;
        perCountry.set(f.country, n + 1);
        usedYears.add(f.years); usedUrls.add(f.flag);
        chosen.push(f);
    }
    return chosen;
}

// Distraktor TEKS ibu kota.
// Negara resmi (Capital Guess): ibu kota negara sekawasan, semua level.
// Subdivisi / wilayah: ibu kota dari negara yang sama, Normal & Hard.
function pickCapitalDistractors(target, pool, need) {
    const level = pickLevel();
    const seen = new Set([target.capital]);
    const chosen = [];
    const take = (list) => {
        for (const f of fisherYates(list)) {
            if (chosen.length >= need) break;
            if (!f.capital || seen.has(f.capital)) continue;
            seen.add(f.capital);
            chosen.push(f.capital);
        }
    };
    if (target.subRegion) {
        if (currentQuiz.skill !== 'newbie' && REGION_SIMILAR_MODES.has(currentQuiz.mode)) geoNeighborLists(target, pool).forEach(list => take(list));
    } else if (isRegionItem(target)) {
        if (level >= 2 || target.remote) {                       // Normal+ (atau wilayah seberang laut): negara asal dulu
            take(pool.filter(f => f.country === target.country && f.type === target.type));
            take(pool.filter(f => f.country === target.country));
        }
        geoNeighborLists(target, pool).forEach(list => take(list));  // Easy: langsung sekawasan
    }
    take(pool);                                                  // sisa slot: acak, tanpa ibu kota kembar
    return chosen;
}
// Pool kandidat sesuai jenis target & mode yang sedang berjalan
// Baru: daftar kandidat dipersempit ke negara populer (lihat skillNarrow)
function getPickPool(target, kind) { return skillNarrow(rawPickPool(target, kind)); }
function rawPickPool(target, kind) {
    if (kind === 'year') return historicalFlags;
    if (currentQuiz.mode === 'continent') return continentFlags[currentQuiz.lastSubMode] || officialCountries;
    if (kind === 'capital' || currentQuiz.mode === 'classic') return officialCountries;
    if (target.years) return historicalFlags;
    if (target.type === 'International Organization') return worldOrganizations;
    if (target.type === 'Unofficial') return unofficial;
    if (target.type) return [...subdivisions, ...territories];
    return officialCountries;
}
// Easy: acak. Normal: tetangga (sub-kawasan / negara yang sama). Hard: bendera mirip dulu, baru tetangga.
function pickFlagDistractors(target, pool, need, opts = {}) {
    const level = pickLevel();
    const chosen = [];
    const seenKeys = new Set([itemKey(target)]);
    const seenUrls = new Set([target.flag]); // dua opsi dengan gambar sama = dua jawaban benar, jadi dilarang
    const take = (list, max = Infinity) => {
        let added = 0;
        for (const f of fisherYates(list)) {
            if (chosen.length >= need || added >= max) break;
            const key = itemKey(f);
            if (seenKeys.has(key) || seenUrls.has(f.flag) || !isPickableFlag(f)) continue;
            seenKeys.add(key); seenUrls.add(f.flag); chosen.push(f); added++;
        }
    };
        if (target.subRegion && currentQuiz.skill !== 'newbie') { // negara resmi (Baru: tanpa bendera mirip / tetangga, langsung acak)
        // Bendera mirip dipakai di SEMUA level. Level hanya mengatur jumlah opsi / waktu.
        const poolNames = new Set(pool.map(f => f.name));
        const lookalikes = [...(pickSimilarIndex.get(target.name) || [])]
            .filter(n => poolNames.has(n))
            .map(n => officialByName.get(n)).filter(Boolean);
        take(lookalikes, 3);
        if (level >= 2 || REGION_SIMILAR_MODES.has(currentQuiz.mode)) {
            geoNeighborLists(target, pool).forEach(list => take(list));   // cluster (Amerika) -> sub-region -> benua
        }
    } else if (target.years) { // bendera historis: era lain dari negara yang sama jadi pengecoh terbaik
        if (level >= 3) { // Hard: bendera dari tahun yang berdekatan (negara mana pun)
            pickYearDistractors(target, pool, need).forEach(f => {
                if (chosen.length >= need || seenKeys.has(itemKey(f)) || seenUrls.has(f.flag)) return;
                seenKeys.add(itemKey(f)); seenUrls.add(f.flag); chosen.push(f);
            });
        } else if (level >= 2) take(pool.filter(f => f.country === target.country), 2);
    } else if (isRegionItem(target)) { // subdivisi / wilayah
        // Easy   : sekawasan (sub-region negara induk) -> lebih luas
        // Normal+: negara & tipe yang sama -> negara yang sama -> sekawasan -> lebih luas
        // Wilayah seberang laut tak punya "tetangga" -> pakai negara induknya di semua level
        if (level >= 2 || target.remote) {
            take(pool.filter(f => f.country === target.country && f.type === target.type));
            take(pool.filter(f => f.country === target.country));
        }
        geoNeighborLists(target, pool).forEach(list => take(list));
    } else if (target.country) { // tidak resmi
        if (level >= 2) {
            take(pool.filter(f => f.country === target.country && f.type === target.type));
            take(pool.filter(f => f.country === target.country));
        }
    }
    take(pool);
    return chosen;
}
const buildPickOptions = (target, kind) => {
    const options = [target, ...pickFlagDistractors(target, getPickPool(target, kind), settings.difficulty - 1)];
    return kind === 'year' ? options : topUpOptions(options);
};

function prefetchNextPick(kind) {
    const next = currentQuiz.dataset && currentQuiz.dataset[0];
    if (!next || currentQuiz.mode === 'combo') { pickPrefetch = null; return; }
    pickPrefetch = {
        key: [currentQuiz.mode, currentQuiz.lastSubMode, kind, settings.difficulty].join('|'),
        target: next,
        promise: buildVerifiedOptions(() => buildPickOptions(next, kind), next)
    };
}

// ---------------------------------------------------------------- render bersama
function renderNameCard(container, main, extra = '') {
    container.innerHTML = '<div class="pick-name-card"><span class="pick-name-main"></span><span class="pick-name-extra"></span></div>';
    container.querySelector('.pick-name-main').textContent = main;
    container.querySelector('.pick-name-extra').textContent = extra;
}
function pickCardText(target, kind) {
    if (kind === 'capital') {
        const { main, extra } = splitCountryName(target.capital);
        return { main, extra: extra ? `(${extra})` : '' };
    }
    const { main, extra } = splitCountryName(target.name);
    const bits = [];
    if (extra) bits.push(`(${extra})`);
    if (kind === 'year' && target.years) bits.push(target.years);
    if (target.country && !target.subRegion) bits.push(target.country); // subdivisi / wilayah / historis: tampilkan negaranya
    return { main, extra: bits.join(' · ') };
}
function showFlagSkeleton(container, count) {
    container.className = `grid gap-3 grid-cols-2 flag-options flag-options-${count}`;
    container.innerHTML = Array.from({ length: count }, () => '<div class="skeleton-block flag-skel"></div>').join('');
}
function renderFlagOptions(container, options) {
    container.innerHTML = '';
    fisherYates(options).forEach((opt, i) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'option-btn btn flag-option';
        btn.dataset.name = itemKey(opt); // dipakai checkAnswer & 50:50 (tombol bergambar tidak punya textContent)
        btn.setAttribute('aria-label', `Option ${String.fromCharCode(65 + i)}`); // nama sengaja tidak dibocorkan
        const frame = document.createElement('span');
        frame.className = 'flag-opt-frame';
        const img = document.createElement('img');
        img.className = 'flag-opt-img';
        img.alt = '';
        img.draggable = false;
        img.src = opt.flag;
        frame.appendChild(img);
        btn.appendChild(frame);
        btn.onclick = () => checkAnswer(opt);
        container.appendChild(btn);
    });
}

// ---------------------------------------------------------------- NAME → FLAG
// kind: 'name' (nama -> bendera), 'capital' (ibu kota -> bendera negaranya), 'year' (negara historis + tahun -> bendera)
async function generatePickFlagQuestion(target, kind = 'name') {
    const token = questionToken;
    const quizPromptEl = document.getElementById('quiz-prompt');
    const flagDisplayQuiz = document.getElementById('flag-display-quiz');
    const optionsContainer = document.getElementById('options-container');
    const promptKey = kind === 'capital' ? 'quizPromptPickCapital' : (kind === 'year' ? 'quizPromptPickYear' : 'quizPromptPickFlag');

    currentQuiz.correctAnswer = target;
    currentQuiz.flagChoice = true;
    quizPromptEl.dataset.translateKey = promptKey;
    delete quizPromptEl.dataset.countryName;
    quizPromptEl.textContent = translations[settings.language][promptKey];

    const card = pickCardText(target, kind);
    renderNameCard(flagDisplayQuiz, card.main, card.extra);
    showFlagSkeleton(optionsContainer, settings.difficulty);

    currentQuiz.loadingPaused = true; // timer global (Time Attack / Combo) berhenti selagi gambar dimuat
    const key = [currentQuiz.mode, currentQuiz.lastSubMode, kind, settings.difficulty].join('|');
    const prefetched = pickPrefetch && pickPrefetch.key === key && pickPrefetch.target === target ? pickPrefetch.promise : null;
    pickPrefetch = null;
    const options = await (prefetched || buildVerifiedOptions(() => buildPickOptions(target, kind), target));
    currentQuiz.loadingPaused = false;

    if (token !== questionToken) return;          // kuis berakhir / soal sudah berganti
    if (!options) {                                // bendera soal rusak: lewati, jangan dihitung
        currentQuiz.questionNumber--;
        loadQuestion();
        return;
    }
    renderFlagOptions(optionsContainer, options);
    currentQuiz.questionStartTime = Date.now();   // waktu preload tidak dihitung sebagai waktu menjawab
    prefetchNextPick(kind);
}

// Combo versi Name → Flag: tiap soal acak antara nama / ibu kota / tahun, semua jawabannya gambar
function loadReverseComboQuestion() {
    const kinds = currentQuiz.skill === 'newbie' ? ['name', 'capital'] : ['name', 'capital', 'year'];
    const kind = kinds[Math.floor(Math.random() * kinds.length)];
    let list;
    if (kind === 'year') list = historicalFlags.filter(isPickableFlag);
    else if (kind === 'capital') list = skillTargets(officialCountries.filter(isReverseCapitalTarget));
    else list = skillTargets([...officialCountries, ...subdivisions, ...territories, ...unofficial, ...worldOrganizations].filter(isPickableFlag));
    generatePickFlagQuestion(list[Math.floor(Math.random() * list.length)], kind);
}

// ---------------------------------------------------------------- TRUE / FALSE
function generateTrueFalseQuestion(target) {
    const token = questionToken;
    const t = translations[settings.language];
    const quizPromptEl = document.getElementById('quiz-prompt');
    const flagDisplayQuiz = document.getElementById('flag-display-quiz');
    const optionsContainer = document.getElementById('options-container');

    let shown = target;
    if (Math.random() < 0.5) { // 50%: pernyataan palsu, nama diganti nama negara lain (Hard: yang mirip, kecuali kembar)
                const fake = pickFlagDistractors(target, getPickPool(target, 'name'), 1)[0];
        if (fake) shown = fake;
    }
    currentQuiz.correctAnswer = target;
    currentQuiz.tfAnswer = shown === target ? 'true' : 'false';

    quizPromptEl.dataset.translateKey = 'quizPromptTrueFalse';
    quizPromptEl.dataset.countryName = shown.name;
    quizPromptEl.textContent = t.quizPromptTrueFalse.replace('{countryName}', shown.name);

    flagDisplayQuiz.innerHTML = '';
    const img = document.createElement('img');
    img.className = 'flag-img mx-auto';
    img.alt = 'Flag';
    img.src = target.flag;
    flagDisplayQuiz.appendChild(img);

    optionsContainer.className = 'grid gap-3 grid-cols-2 tf-options';
    optionsContainer.innerHTML = '';
    [['true', 'fa-check', 'tfTrue'], ['false', 'fa-xmark', 'tfFalse']].forEach(([value, icon, labelKey]) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `option-btn btn tf-option tf-${value}`;
        btn.dataset.name = value;
        btn.innerHTML = `<i class="fa-solid ${icon}"></i><span data-translate-key="${labelKey}"></span>`;
        btn.querySelector('span').textContent = t[labelKey];
        btn.onclick = () => checkAnswer(value);
        optionsContainer.appendChild(btn);
    });

    onFlagReady(img, token, () => {
        currentQuiz.questionStartTime = Date.now();
        startQuestionTimer(TF_SECONDS[pickLevel()], () => checkAnswer(null));
    });
}

// ---------------------------------------------------------------- BLUR REVEAL
function generateBlurQuestion(target) {
    const token = questionToken;
    generateFlagQuestion(target, false, pickLevel() >= 2); // bendera mirip di Normal & Hard
    const img = document.querySelector('#flag-display-quiz img');
    if (!img) return;
    const seconds = BLUR_SECONDS[pickLevel()];
    img.dataset.blur = '1';
    img.style.transition = 'none';
    img.style.filter = 'blur(20px)';
    onFlagReady(img, token, () => {
        currentQuiz.questionStartTime = Date.now();
        void img.offsetWidth; // paksa reflow supaya transisi berjalan dari blur penuh
        img.style.transition = `filter ${seconds}s linear`;
        img.style.filter = 'blur(0px)';
        startQuestionTimer(seconds, () => checkAnswer(null));
    });
}

// ---------------------------------------------------------------- ODD ONE OUT
async function generateOddQuestion(target) {
    const token = questionToken;
    const t = translations[settings.language];
    const quizPromptEl = document.getElementById('quiz-prompt');
    const flagDisplayQuiz = document.getElementById('flag-display-quiz');
    const optionsContainer = document.getElementById('options-container');
    const count = ODD_COUNTS[pickLevel()];

    currentQuiz.correctAnswer = target; // target = bendera yang "berbeda"
    currentQuiz.flagChoice = true;
    quizPromptEl.dataset.translateKey = 'quizPromptOdd';
    delete quizPromptEl.dataset.countryName;
    quizPromptEl.textContent = t.quizPromptOdd;
    renderNameCard(flagDisplayQuiz, t.mode_odd_title, '');
    showFlagSkeleton(optionsContainer, count);

    let groupRegion = null;
    const build = () => {
        const candidates = skillNarrow(officialCountries.filter(f => isPickableFlag(f) && !ODD_EXCLUDED.has(f.name)));
        const viable = ODD_REGIONS.filter(r => r !== target.region && candidates.filter(f => f.region === r).length >= count - 1);
        groupRegion = viable[Math.floor(Math.random() * viable.length)];
        const others = [];
        const urls = new Set([target.flag]);
        for (const f of fisherYates(candidates.filter(f => f.region === groupRegion))) {
            if (others.length >= count - 1) break;
            if (!urls.has(f.flag)) { urls.add(f.flag); others.push(f); }
        }
        return [target, ...others];
    };
    currentQuiz.loadingPaused = true;
    const options = await buildVerifiedOptions(build, target);
    currentQuiz.loadingPaused = false;

    if (token !== questionToken) return;
    if (!options) { currentQuiz.questionNumber--; loadQuestion(); return; }
    renderFlagOptions(optionsContainer, options);
    currentQuiz.oddInfo = { odd: splitCountryName(target.name).main, region: target.region, group: groupRegion };
    currentQuiz.questionStartTime = Date.now();
}

function checkAnswer(selectedOption) {
    const qFrac = clearQuestionTimer(); // sisa waktu (0..1) untuk bonus XP Blur Reveal
    const timedOut = selectedOption === null; 
    if (currentQuiz.questionStartTime) {
        const responseTime = (Date.now() - currentQuiz.questionStartTime) / 1000;
        currentQuiz.responseTimes.push(responseTime);
        currentQuiz.questionStartTime = null;
    }
    Array.from(document.getElementById('options-container').children).forEach(btn => btn.disabled = true); 
    const typeNameSubmit = document.getElementById('type-name-submit');
    if (typeNameSubmit) typeNameSubmit.disabled = true;
    const promptKey = document.getElementById('quiz-prompt').dataset.translateKey;
    const isCapitalGuess = promptKey === 'quizPromptGuessCapital';
    const isYearGuess = promptKey === 'quizPromptYear';
    const isTrueFalse = promptKey === 'quizPromptTrueFalse';
    const flagChoice = !!currentQuiz.flagChoice; // jawaban berupa gambar bendera
    const correctId = isTrueFalse ? currentQuiz.tfAnswer
        : (flagChoice ? itemKey(currentQuiz.correctAnswer)
        : (isCapitalGuess ? currentQuiz.correctAnswer.capital : (isYearGuess ? currentQuiz.correctAnswer.years : currentQuiz.correctAnswer.name)));
    const typedAnswerActive = settings.typeNameMode && !isYearGuess && !flagChoice && !isTrueFalse;
    let selectedId;
    if (timedOut) {
        selectedId = null; // waktu habis = salah
    } else if (typedAnswerActive && typeof selectedOption === 'string') {
        selectedId = correctId;
        const targetText = isCapitalGuess ? currentQuiz.correctAnswer.capital : correctId;
        const isMatch = fuzzyMatch(selectedOption, targetText);
        selectedId = isMatch ? targetText : selectedOption;
    } else {
        selectedId = flagChoice ? itemKey(selectedOption) : (typeof selectedOption === 'object' ? (isYearGuess ? selectedOption.years : selectedOption.name) : selectedOption);
    }
    const selectedButton = Array.from(document.getElementById('options-container').children).find(b => (b.dataset.name ?? b.textContent) == selectedId); 
    const correctButton = Array.from(document.getElementById('options-container').children).find(b => (b.dataset.name ?? b.textContent) == correctId); 
    const flagImg = document.querySelector("#flag-display-quiz img");
    const nameCard = document.querySelector("#flag-display-quiz .pick-name-card");
    if (selectedId === correctId) { 
        if (settings.soundEnabled !== false) sfxCorrect.play().catch(e => {});
        if ("vibrate" in navigator) navigator.vibrate([40, 20, 40]); // Haptic: 2 ketukan pendek
        currentQuiz.correctCount++;
        currentQuiz.comboStreak = (currentQuiz.comboStreak || 0) + 1;
        renderQuizStreak();
        if (currentQuiz.comboStreak >= 2) showComboNotification(currentQuiz.comboStreak);
        
        let xpReward = 10; 
        switch (currentQuiz.mode) {
            case 'classic': case 'continent': xpReward = 5; break;
            case 'capitalGuess': xpReward = 10; break;
            case 'yearGuess': case 'timeAttack': xpReward = 25; break;
            case 'survival': xpReward = 35; break;
            case 'combo': xpReward = 50; break;
            case 'trueFalse': xpReward = 3; break;
            case 'blurReveal': xpReward = 5 + Math.round(10 * qFrac); break; // 5-15 XP: makin cepat makin besar
            case 'oddOneOut': xpReward = 8; break;
            case 'subdivision': xpReward = 10; break;
        }
        
        const multiplier = getStreakMultiplier() + getExpertXpBonus();
        xpReward = Math.round(xpReward * multiplier);
        currentQuiz.score += xpReward; 
        document.getElementById('score').textContent = currentQuiz.score; 
        
        const typeNameFeedback = document.getElementById('type-name-feedback');
        if (typedAnswerActive && typeNameFeedback) {
            const feedbackLabel = isCapitalGuess ? (translations[settings.language].correctCapital || 'Capital:') : (translations[settings.language].correctAnswer || 'Correct:');
            typeNameFeedback.innerHTML = `<i class="fa-solid fa-check text-base mr-1"></i> ${feedbackLabel} <span class="ml-1">${correctId}</span>`;
            typeNameFeedback.className = 'mt-2 text-sm font-bold flex items-center justify-center';
            typeNameFeedback.style.color = 'var(--success-color)';
            typeNameFeedback.classList.remove('hidden');
        }
        if(selectedButton) { selectedButton.classList.add('correct'); showFloatingXP(xpReward, selectedButton); }
        if (nameCard) nameCard.classList.add('is-correct');
        if(flagImg) flagImg.classList.add('correct-flag');
               
    } else { 
        if ("vibrate" in navigator) navigator.vibrate(100);
        currentQuiz.wrongCount++;
        currentQuiz.comboStreak = 0; // Reset combo
        renderQuizStreak();
        if (currentQuiz.mode === 'survival' || currentQuiz.mode === 'combo') { currentQuiz.lives--; renderQuizLives(); }
        if (!currentQuiz.missedFlags) currentQuiz.missedFlags = [];
        if (currentQuiz.correctAnswer && !currentQuiz.missedFlags.some(f => f.name === currentQuiz.correctAnswer.name)) currentQuiz.missedFlags.push(currentQuiz.correctAnswer);
        const typeNameFeedback = document.getElementById('type-name-feedback');
        if (typedAnswerActive && typeNameFeedback) {
            const wrongLabel = isCapitalGuess ? (translations[settings.language].wrongCapital || 'Capital:') : (translations[settings.language].wrongAnswer || 'Answer:');
            typeNameFeedback.innerHTML = `<i class="fa-solid fa-xmark text-base mr-1"></i> ${wrongLabel} <span class="ml-1">${correctId}</span>`;
            typeNameFeedback.className = 'mt-2 text-sm font-bold flex items-center justify-center';
            typeNameFeedback.style.color = 'var(--error-color)';
            typeNameFeedback.classList.remove('hidden');
        }
        if(selectedButton) selectedButton.classList.add('incorrect');
        if (nameCard) nameCard.classList.add('is-incorrect'); 
        if(correctButton) correctButton.classList.add('correct'); 
        if(flagImg) flagImg.classList.add('incorrect-flag');
    } 
    
    // Reveal tambahan: Blur Reveal (buka blur) & Odd One Out (jelaskan jawabannya)
    const blurImg = document.querySelector('#flag-display-quiz img[data-blur]');
    if (blurImg) { blurImg.style.transition = 'filter 0.3s ease'; blurImg.style.filter = 'blur(0px)'; }
    if (currentQuiz.oddInfo && nameCard) {
        const info = currentQuiz.oddInfo;
        const extraEl = nameCard.querySelector('.pick-name-extra');
        if (extraEl) extraEl.textContent = translations[settings.language].oddReveal.replace('{odd}', info.odd).replace('{region}', regionLabel(info.region)).replace('{group}', regionLabel(info.group));
    }
    if ((currentQuiz.mode === 'survival' || currentQuiz.mode === 'combo') && currentQuiz.lives <= 0) {
        clearInterval(currentQuiz.timerId);
        currentQuiz.timerId = null;
        setTimeout(endQuiz, 1500);
    } else {
        setTimeout(() => { if(flagImg) flagImg.classList.remove("correct-flag", "incorrect-flag"); loadQuestion(); }, 1500);
    }
}
function showComboNotification(count) {
    document.getElementById('combo-notification')?.remove();
    const badge = document.createElement('div');
    badge.id = 'combo-notification';
    badge.style.cssText = 'position:fixed; top:110px; left:50%; z-index:9999; pointer-events:none; animation: comboIn 0.4s cubic-bezier(0.34,1.56,0.64,1) forwards;';
    badge.innerHTML = `
        <div style="background:linear-gradient(90deg,#f97316,#f59e0b); padding:7px 18px; border-radius:999px; font-weight:900; color:#fff; font-size:0.85rem; box-shadow:0 4px 15px rgba(249,115,22,0.4); white-space:nowrap; display:flex; align-items:center; gap:6px; border:1px solid rgba(255,255,255,0.2);">
            <i class="fa-solid fa-fire" style="filter:drop-shadow(0 0 8px rgba(255,255,255,0.8));"></i>
            ${count}x COMBO!
        </div>`;
    document.body.appendChild(badge);
    setTimeout(() => badge.remove(), 1500);
}
function renderQuizStreak() {
    const iconEl = document.getElementById('quiz-streak-icon');
    const valEl = document.getElementById('quiz-streak-value');
    if (!iconEl || !valEl) return;
    const streak = currentQuiz.comboStreak || 0;
    valEl.textContent = streak;
    const active = streak >= 2;
    iconEl.style.color = active ? '#f97316' : 'var(--subtle-text-color)';
    valEl.style.color = active ? '#f97316' : 'var(--subtle-text-color)';
}
function renderQuizLives() {
    const wrap = document.getElementById('quiz-lives-wrap');
    const heartsEl = document.getElementById('quiz-lives-hearts');
    if (!wrap || !heartsEl) return;
    const isLifeMode = currentQuiz.mode === 'survival' || currentQuiz.mode === 'combo';
    wrap.classList.toggle('is-inactive', !isLifeMode);
    if (!isLifeMode) {
        // mode tanpa nyawa: 3 hati abu-abu statis (ubah angka 3 kalau mau jumlah lain)
        heartsEl.innerHTML = '<i class="fa-solid fa-heart"></i>'.repeat(3);
        return;
    }
    const maxLives = currentQuiz.mode === 'survival' ? 3 : 1;
    let html = '';
    for (let i = 0; i < maxLives; i++) {
        const filled = i < currentQuiz.lives;
        html += `<i class="fa-solid fa-heart text-xs" style="color:${filled ? 'var(--error-color)' : 'var(--card-border-color)'};"></i>`;
    }
    heartsEl.innerHTML = html;
}
function updatePowerup5050Label() {
    const labelEl = document.getElementById('powerup-5050-count');
    if (labelEl) labelEl.textContent = `50:50 (${powerUp5050Remaining})`;
}
function use5050Powerup() {
    if (powerUp5050Used || powerUp5050Remaining <= 0 || (settings.typeNameMode && !isChoiceOnlyMode(currentQuiz.mode)) || currentQuiz.mode === 'trueFalse' || settings.difficulty < 4 || currentQuiz.skill === 'expert') return;
    const optionsContainer = document.getElementById('options-container');
    if (!optionsContainer) return;
    const buttons = Array.from(optionsContainer.children).filter(b => b.tagName === 'BUTTON' && !b.disabled);
    if (buttons.length < settings.difficulty) return;
    const promptEl = document.getElementById('quiz-prompt');
    const promptKey = promptEl ? promptEl.dataset.translateKey : null;
    const isCapitalGuess = promptKey === 'quizPromptGuessCapital';
    const isYearGuess = promptKey === 'quizPromptYear';
    const correctId = isCapitalGuess ? currentQuiz.correctAnswer.capital : (isYearGuess ? currentQuiz.correctAnswer.years : currentQuiz.correctAnswer.name);
    const correctKey = currentQuiz.flagChoice ? itemKey(currentQuiz.correctAnswer) : correctId;
    const wrongButtons = buttons.filter(b => (b.dataset.name ?? b.textContent) != correctKey);
    const shuffled = [...wrongButtons].sort(() => 0.5 - Math.random());
    const eliminateCount = Math.floor(settings.difficulty / 2);
    shuffled.slice(0, eliminateCount).forEach(b => { b.disabled = true; b.classList.add('fifty-fifty-out'); });
    powerUp5050Used = true;
    powerUp5050Remaining--;
    updatePowerup5050Label();
    const fiftyBtn = document.getElementById('powerup-5050-btn');
    if (fiftyBtn) { fiftyBtn.disabled = true; fiftyBtn.style.opacity = '0.4'; fiftyBtn.style.pointerEvents = 'none'; }
}
function showFloatingXP(amount, targetElement) {
    const xpPopup = document.createElement('div');
    xpPopup.className = 'xp-floating-text';
    xpPopup.textContent = `+${amount} XP`;
    const rect = targetElement.getBoundingClientRect();
    xpPopup.style.left = `${rect.left + (rect.width / 2)}px`;
    xpPopup.style.top = `${rect.top}px`;
    document.body.appendChild(xpPopup);
    setTimeout(() => { xpPopup.remove(); }, 1000);
}
const ACHIEVEMENTS = [
    { id: 'rookie', icon: 'fa-seedling', name: { en: 'Rookie', id: 'Rookie' }, desc: { en: 'Finish Starter Flags', id: 'Selesaikan Starter Flags' }, guest: true, test: s => s.starterDone },
    { id: 'first_quiz', icon: 'fa-flag', name: { en: 'First Quiz', id: 'Kuis Pertama' }, desc: { en: 'Complete your first quiz', id: 'Selesaikan kuis pertamamu' }, guest: true, test: s => s.totalQuizzes >= 1 },
    { id: 'on_fire', icon: 'fa-fire', name: { en: 'On Fire', id: 'Lagi Panas' }, desc: { en: '10-day streak', id: 'Streak 10 hari' }, test: s => s.streak >= 10 },
    { id: 'legend_streak', icon: 'fa-bolt', name: { en: 'Streak Legend', id: 'Legenda Streak' }, desc: { en: '30-day streak', id: 'Streak 30 hari' }, test: s => s.streak >= 30 },
    { id: 'quiz_nerd', icon: 'fa-book', name: { en: 'Quiz Nerd', id: 'Kutu Kuis' }, desc: { en: '25 quizzes played', id: '25 kuis dimainkan' }, test: s => s.totalQuizzes >= 25 },
    { id: 'veteran', icon: 'fa-medal', name: { en: 'Veteran', id: 'Veteran' }, desc: { en: '100 quizzes played', id: '100 kuis dimainkan' }, test: s => s.totalQuizzes >= 100 },
    { id: 'accurate', icon: 'fa-bullseye', name: { en: 'Sharp Shooter', id: 'Akurat' }, desc: { en: '90%+ accuracy (min. 5 quizzes)', id: 'Akurasi 90%+ (min. 5 kuis)' }, test: s => s.totalQuizzes >= 5 && s.accuracy >= 90 },
    { id: 'perfectionist', icon: 'fa-star', name: { en: 'Perfectionist', id: 'Perfeksionis' }, desc: { en: '5 perfect quizzes', id: '5 kuis sempurna' }, test: s => s.perfectQuizzes >= 5 },
    { id: 'xp_master', icon: 'fa-crown', name: { en: 'XP Master', id: 'Master XP' }, desc: { en: 'Reach Level 10', id: 'Capai Level 10' }, test: s => s.level >= 10 }
];
function getPlayerStatsSnapshot() {
    const totalQuizzes = parseInt(localStorage.getItem('flagx-totalquizzes') || 0);
    const lifetimeCorrect = parseInt(localStorage.getItem('flagx-lifetimecorrect') || 0);
    const lifetimeAttempted = parseInt(localStorage.getItem('flagx-lifetimeattempted') || 0);
    const perfectQuizzes = parseInt(localStorage.getItem('flagx-perfectquizzes') || 0);
    const streak = parseInt(localStorage.getItem('flagx-streak') || 0);
    const xp = parseInt(localStorage.getItem('flagx-totalscore') || 0);
    return {
        totalQuizzes, perfectQuizzes, streak,
        starterDone: localStorage.getItem('flagx-starter-done') === '1',
        accuracy: lifetimeAttempted > 0 ? Math.round((lifetimeCorrect / lifetimeAttempted) * 100) : 0,
        level: calculateLevel(xp)
    };
}
// ----------------------------------------------------------------------------
// ACHIEVEMENT STORAGE (localStorage + Firestore)
// ----------------------------------------------------------------------------
// Unlock disimpan sebagai CATATAN { [id]: timestampMs }, bukan dihitung ulang dari stat.
// Jadi sekali terbuka tidak bisa terkunci lagi (streak reset, akurasi turun, dll).
//   - Badge dengan `guest: true` (Rookie, First Quiz) bisa dibuka tanpa login; disimpan di
//     localStorage, lalu digabung ke akun saat login (lihat syncScoreToCloud).
//   - Badge lain hanya bisa dibuka saat sudah login DAN data akun sudah ter-sync.
//   - Setelah logout, badge yang sudah didapat tetap tampil di perangkat. Login ke AKUN LAIN
//     menimpanya dengan data akun tujuan (isAccountSwitch di syncScoreToCloud), jadi tidak bocor.
// ----------------------------------------------------------------------------
const ACHIEVEMENTS_KEY = 'flagx-achievements';

function loadAchievements() {
    try {
        const raw = JSON.parse(localStorage.getItem(ACHIEVEMENTS_KEY) || '{}');
        return (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    } catch (e) { return {}; }
}
function saveAchievements(map) {
    localStorage.setItem(ACHIEVEMENTS_KEY, JSON.stringify(map || {}));
}
// Gabung dua catatan: id mana pun yang ada di salah satunya ikut; timestamp = yang paling awal
function mergeAchievementMaps(a, b) {
    const out = {};
    new Set([...Object.keys(a || {}), ...Object.keys(b || {})]).forEach(id => {
        const times = [a && a[id], b && b[id]].filter(t => Number.isFinite(t) && t > 0);
        if (times.length) out[id] = Math.min(...times);
    });
    return out;
}
// "Synced" = akun asli yang data lokalnya sudah digabung dengan cloud (syncScoreToCloud sudah selesai).
// Gerbang ini mencegah stat sisa akun lama membuka badge di akun baru.
function isSyncedRealUser() {
    const u = auth && auth.currentUser;
    return isRealUser(u) && localStorage.getItem('flagx-last-uid') === u.uid;
}
const canEarnAchievement = (a) => !!a.guest || isSyncedRealUser();

// Untuk tampilan: badge yang sudah tercatat tetap terbuka walau pemain logout.
// Yang butuh login hanyalah MEMBUKA badge baru (lihat canEarnAchievement).
function isAchievementUnlocked(a, map = loadAchievements()) {
    return !!map[a.id];
}
function getUnlockedAchievementCount() {
    const map = loadAchievements();
    return ACHIEVEMENTS.filter(a => isAchievementUnlocked(a, map)).length;
}
function syncAchievementsToCloud(map) {
    if (!db || !isSyncedRealUser()) return;
    // merge:true menggabung per-key di dalam map, jadi tidak menimpa badge yang sudah ada di cloud
    setDoc(doc(db, "users", auth.currentUser.uid), { achievements: map }, { merge: true })
        .catch(e => console.error('Achievements sync error:', e));
}
// Cek semua badge, simpan yang baru terbuka. Hanya menambah, tidak pernah menghapus.
function evaluateAchievements({ silent = false } = {}) {
    const stats = getPlayerStatsSnapshot();
    const map = loadAchievements();
    const newly = [];
    ACHIEVEMENTS.forEach(a => {
        if (map[a.id] || !canEarnAchievement(a)) return;
        if (a.test(stats)) { map[a.id] = Date.now(); newly.push(a); }
    });
    if (newly.length) {
        saveAchievements(map);
        syncAchievementsToCloud(map);
        if (!silent) queueAchievementCelebration(newly);
    }
    refreshAchievementUI();
    return newly;
}
// ----------------------------------------------------------------------------
// MODAL PERAYAAN BADGE
// ----------------------------------------------------------------------------
// Badge baru masuk antrean lalu tampil satu per satu, SETELAH modal lain (Level Up, Streak,
// izin notifikasi, dst.) selesai dan pemain tidak sedang di tengah kuis. 3+ badge sekaligus
// diringkas jadi satu modal supaya tidak spam (mis. login pertama dengan banyak stat).
// Rookie tidak lewat sini: layar hadiah Starter Flags sudah merayakannya
// (finishStarter memanggil evaluateAchievements dengan silent).
// ----------------------------------------------------------------------------
const ACHV_SUMMARY_THRESHOLD = 3;
const ACHV_HEX_SVG = '<svg class="achv-hex-bg" viewBox="0 0 30 34"><polygon points="15,2 28,9.5 28,24.5 15,32 2,24.5 2,9.5"/></svg>';
let achvQueue = [];
let achvTimer = null;

function queueAchievementCelebration(newly) {
    if (!newly || !newly.length) return;
    const total = getUnlockedAchievementCount();
    if (newly.length >= ACHV_SUMMARY_THRESHOLD) {
        achvQueue.push({ list: newly, count: total });
    } else {
        // hitungan "n/total" naik bertahap, bukan langsung angka akhir di modal pertama
        newly.forEach((a, i) => achvQueue.push({ list: [a], count: total - (newly.length - 1 - i) }));
    }
    pumpAchievementModal(1500);   // jeda: biarkan layar hasil, Level Up (600ms) dan Streak (1200ms) muncul lebih dulu
}
function achievementModalBlocked() {
    return !!(document.getElementById('app-loading-screen')
        || document.querySelector('.modal.active:not(#achievement-unlock-modal), .bottom-sheet-overlay.active:not(.closing)')
        || document.querySelector('#quiz-screen.active, #starter-screen.active, #starter-result-screen.active'));
}
function pumpAchievementModal(delay = 800) {
    if (achvTimer) return;
    achvTimer = setTimeout(() => {
        achvTimer = null;
        if (!achvQueue.length) return;
        if (achievementModalBlocked()) { pumpAchievementModal(800); return; }
        showNextAchievementModal();
    }, delay);
}
function showNextAchievementModal() {
    const modal = document.getElementById('achievement-unlock-modal');
    if (!modal) { achvQueue = []; return; }
    if (modal.classList.contains('active')) { pumpAchievementModal(800); return; }   // masih terbuka / sedang menutup
    const item = achvQueue.shift();
    if (!item) return;
    const lang = settings.language;
    const t = translations[lang] || translations.en;
    const tx = (key) => t[key] || translations.en[key] || '';
    const nm = (a) => a.name[lang] || a.name.en;
    const hero = document.getElementById('achv-unlock-hero');
    const kicker = document.getElementById('achv-unlock-kicker');
    const nameEl = document.getElementById('achv-unlock-name');
    const descEl = document.getElementById('achv-unlock-desc');
    const countEl = document.getElementById('achv-unlock-count');
    const btn = document.getElementById('close-achievement-unlock-btn');
    const esc = (str) => String(str).replace(/"/g, '&quot;');

    if (item.list.length === 1) {
        const a = item.list[0];
        if (hero) hero.innerHTML = `<div class="achv-hex-badge unlocked achv-modal-hex" title="${esc(nm(a))}">${ACHV_HEX_SVG}<i class="fa-solid ${a.icon}"></i></div>`;
        if (kicker) { kicker.textContent = tx('achievementModalTitle'); kicker.classList.remove('hidden'); }
        if (nameEl) nameEl.textContent = nm(a);
        if (descEl) descEl.textContent = a.desc[lang] || a.desc.en;
    } else {
        if (hero) hero.innerHTML = item.list.map((a, i) =>
            `<div class="achv-hex-badge unlocked achv-modal-hex achv-modal-hex--sm" style="--i:${i}" title="${esc(nm(a))}">${ACHV_HEX_SVG}<i class="fa-solid ${a.icon}"></i></div>`).join('');
        if (kicker) kicker.classList.add('hidden');
        if (nameEl) nameEl.textContent = tx('achievementsUnlockedMulti').replace('{n}', item.list.length);
        if (descEl) descEl.textContent = item.list.map(nm).join(' · ');
    }
    if (countEl) countEl.textContent = tx('achievementModalProgress').replace('{n}', item.count).replace('{total}', ACHIEVEMENTS.length);
    if (btn) btn.textContent = achvQueue.length ? tx('nextBtn') : tx('awesomeBtn');

    modal.classList.add('active');
    document.body.classList.add('modal-open');
    fireConfetti();
}
function refreshAchievementUI() {
    try {
        renderAchievementSheet();
        renderAchievementPreviewRow();
        syncDesktopProfileCard();
    } catch (e) { console.error('Achievement UI refresh error:', e); }
}
function setAchievementCountText(text) {
    ['achievement-unlock-count', 'profile-achievement-count', 'guest-achievement-count'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
    });
}
// =====================================================================
// LANGKAH 3 — JS ACHIEVEMENT SHEET
// ---------------------------------------------------------------------
// GANTI DI: script.js
// Cari  function renderAchievementSheet() {
// Ganti seluruh function itu (sampai kurung } penutupnya, tepat sebelum
// function renderAchievementPreviewRow()) dengan kode di bawah.
// Fungsi lain tidak perlu diubah. ACHV_HEX_SVG & escapeHTML sudah ada di script.js.
// =====================================================================

function renderAchievementSheet() {
    const lang = settings.language;
    const t = translations[lang] || translations.en;
    const map = loadAchievements();
    const loggedIn = isRealUser(auth && auth.currentUser);
    const loginLabel = t.achievementLoginToUnlock || translations.en.achievementLoginToUnlock;
    let unlockedCount = 0;
    const grid = document.getElementById('achievement-grid');
    const cardsHtml = ACHIEVEMENTS.map((a, i) => {
        const unlocked = isAchievementUnlocked(a, map);
        if (unlocked) unlockedCount++;
        const needsLogin = !unlocked && !a.guest && !loggedIn;
        return `
            <div class="achv-card ${unlocked ? 'is-unlocked' : 'is-locked'}" style="--i:${i}">
                <div class="achv-hex-badge achv-card-hex ${unlocked ? 'unlocked' : ''}">${ACHV_HEX_SVG}<i class="fa-solid ${unlocked ? a.icon : 'fa-lock'}"></i></div>
                <p class="achv-card-name">${escapeHTML(a.name[lang] || a.name.en)}</p>
                <p class="achv-card-desc">${escapeHTML(a.desc[lang] || a.desc.en)}</p>
                ${needsLogin ? `<span class="achv-card-login"><i class="fa-solid fa-right-to-bracket"></i>${escapeHTML(loginLabel)}</span>` : ''}
            </div>`;
    }).join('');
    if (grid) grid.innerHTML = cardsHtml;

    const total = ACHIEVEMENTS.length;
    const pct = Math.round((unlockedCount / total) * 100);
    const bar = document.getElementById('achievement-sheet-progress-bar');
    if (bar) {
        bar.style.width = `${pct}%`;
        bar.parentElement?.setAttribute('aria-valuenow', String(pct));
    }
    setAchievementCountText(`${unlockedCount}/${total}`);
    // Ajakan login hanya untuk guest
    document.getElementById('achievement-guest-cta')?.classList.toggle('hidden', loggedIn);
}
function renderAchievementPreviewRow() {
    const lang = settings.language;
    const map = loadAchievements();
    const hexPoints = '15,2 28,9.5 28,24.5 15,32 2,24.5 2,9.5';
    let unlockedCount = 0;
    const badgesHtml = ACHIEVEMENTS.map(a => {
        const unlocked = isAchievementUnlocked(a, map);
        if (unlocked) unlockedCount++;
        const label = (a.name[lang] || a.name.en).replace(/"/g, '&quot;');
        return `<div class="achv-hex-badge ${unlocked ? 'unlocked' : ''}" title="${label}"><svg class="achv-hex-bg" viewBox="0 0 30 34"><polygon points="${hexPoints}"/></svg><i class="fa-solid ${unlocked ? a.icon : 'fa-lock'}"></i></div>`;
    }).join('');
    const pct = Math.round((unlockedCount / ACHIEVEMENTS.length) * 100);
    // dua tampilan: panel profil (login) dan kartu guest
    [['profile-achievement-preview-row', 'profile-achievement-progress-bar'],
     ['guest-achievement-preview-row', 'guest-achievement-progress-bar']].forEach(([rowId, barId]) => {
        const row = document.getElementById(rowId);
        if (row) row.innerHTML = badgesHtml;
        const bar = document.getElementById(barId);
        if (bar) bar.style.width = `${pct}%`;
    });
}
function fireConfetti() {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const colors = ['#7B47F5', '#EC41B1', '#facc15', '#a78bfa', '#22c55e'];
    const burst = document.createElement('div');
    burst.className = 'confetti-burst';
    for (let i = 0; i < 42; i++) {
        const piece = document.createElement('div');
        piece.className = 'confetti-piece';
        piece.style.left = (Math.random() * 100) + '%';
        piece.style.background = colors[Math.floor(Math.random() * colors.length)];
        piece.style.animationDelay = (Math.random() * 0.35) + 's';
        piece.style.animationDuration = (2 + Math.random() * 1.3) + 's';
        piece.style.setProperty('--confetti-drift', (Math.random() * 160 - 80) + 'px');
        burst.appendChild(piece);
    }
    document.body.appendChild(burst);
    setTimeout(() => burst.remove(), 3600);
}
async function endQuiz() {
    clearInterval(currentQuiz.timerId);
    questionToken++;
    clearQuestionTimer();
    const correct = currentQuiz.correctCount || 0;
    const wrong = currentQuiz.wrongCount || 0;
    const timeouts = currentQuiz.timeoutCount || 0;
    const totalAttempted = correct + wrong + timeouts;
    const accuracy = totalAttempted > 0 ? Math.round((correct / totalAttempted) * 100) : 0;
    const avgTime = currentQuiz.responseTimes && currentQuiz.responseTimes.length > 0 ? (currentQuiz.responseTimes.reduce((a, b) => a + b, 0) / currentQuiz.responseTimes.length).toFixed(1) + 's' : '-';
    const elMap = { 'res-correct': correct, 'res-wrong': wrong, 'res-accuracy': accuracy + '%', 'res-avg-time': avgTime };
    Object.entries(elMap).forEach(([id, val]) => { const el = document.getElementById(id); if (el) el.textContent = val; });
    const newTotalQuizzes = parseInt(localStorage.getItem('flagx-totalquizzes') || 0) + 1;
    const newLifetimeCorrect = parseInt(localStorage.getItem('flagx-lifetimecorrect') || 0) + correct;
    const newLifetimeAttempted = parseInt(localStorage.getItem('flagx-lifetimeattempted') || 0) + totalAttempted;
    localStorage.setItem('flagx-totalquizzes', newTotalQuizzes);
    localStorage.setItem('flagx-lifetimecorrect', newLifetimeCorrect);
    localStorage.setItem('flagx-lifetimeattempted', newLifetimeAttempted);
    if (isRealUser(auth.currentUser)) {
        try {
            const userRef = doc(db, "users", auth.currentUser.uid);
            await setDoc(userRef, {
                totalQuizzes: newTotalQuizzes,
                lifetimeCorrect: newLifetimeCorrect,
                lifetimeAttempted: newLifetimeAttempted
            }, { merge: true });
        } catch (e) {
            console.error("Failed to sync lifetime stats:", e);
        }
    }
   
    saveQuizToHistory({
        mode: currentQuiz.lastMode || currentQuiz.mode,
        reverse: !!currentQuiz.reverse,
        score: currentQuiz.score, correct, wrong, accuracy,
        avgTime: currentQuiz.responseTimes && currentQuiz.responseTimes.length > 0 ? parseFloat((currentQuiz.responseTimes.reduce((a, b) => a + b, 0) / currentQuiz.responseTimes.length).toFixed(1)) : null,
        date: new Date().toISOString()
    });
    const oldTotalXP = parseInt(localStorage.getItem('flagx-totalscore') || 0);
    const oldLevel = calculateLevel(oldTotalXP);
    
    await addToTotalScore(currentQuiz.score);
    
    const newTotalXP = parseInt(localStorage.getItem('flagx-totalscore') || 0);
    const newLevel = calculateLevel(newTotalXP);
        
    const finalScoreEl = document.getElementById('final-score');
    if (finalScoreEl) animateCounter(finalScoreEl, currentQuiz.score);
    const resultsMessageEl = document.getElementById('results-message');
        
    let msgText = "";
    const lang = settings.language;
    const mode = currentQuiz.lastMode || currentQuiz.mode;
    if ((mode === 'survival' || mode === 'combo') && currentQuiz.lives <= 0) {
        const key = mode === 'combo' ? 'comboResultMessage' : 'survivalResultMessage';
        msgText = translations[lang][key].replace('{questions}', currentQuiz.questionNumber - 1).replace('{score}', currentQuiz.score);
    } else if (mode === 'timeAttack') {
        msgText = (translations[lang].timeAttackResultMessage || translations[lang].resultsMessage).replace('{questions}', currentQuiz.correctCount || 0).replace('{score}', currentQuiz.score);
    } else {
        msgText = translations[lang].resultsMessage.replace('{score}', currentQuiz.score);
    }
    resultsMessageEl.textContent = msgText;
    const resultData = { score: currentQuiz.score, msg: msgText, lastMode: currentQuiz.lastMode, lastSubMode: currentQuiz.lastSubMode, reverse: !!currentQuiz.reverse, bookmarkQuizType: currentQuiz.bookmarkQuizType, missedFlags: currentQuiz.missedFlags, correct: correct, wrong: wrong, accuracy: accuracy, avgTime: avgTime };
    localStorage.setItem('lastQuizResult', JSON.stringify(resultData));
    document.getElementById('play-again-btn').onclick = () => playAgain(resultData);
    const shareBtn = document.getElementById('share-score-btn');
    if (shareBtn) shareBtn.onclick = shareScore;
            
const backToMenuBtn = document.getElementById('back-to-menu-btn');
const backToMenuLabel = document.getElementById('back-to-menu-label');
if (backToMenuBtn && backToMenuLabel) {
    if (currentQuiz.lastMode === 'bookmarks') {
        backToMenuLabel.setAttribute('data-translate-key', 'backToBookmarks');
        backToMenuLabel.textContent = translations[settings.language].backToBookmarks;
        backToMenuBtn.onclick = () => showBookmarksLibrary();
    } else {
        backToMenuLabel.setAttribute('data-translate-key', 'backToQuizModes');
        backToMenuLabel.textContent = translations[settings.language].backToQuizModes;
        backToMenuBtn.onclick = () => showScreen('quiz-modes-screen');
    }
}
    renderMissedFlags(currentQuiz.missedFlags);
    if (currentQuiz.score > 0) updateStreak();
    // Simpan completion Daily Challenge
    if ((currentQuiz.lastMode || currentQuiz.mode) === 'daily') {
        localStorage.setItem('flagx-daily-date', new Date().toDateString());
        initDailyChallengeBanner(); // Update tampilan banner di home
    }
    if (accuracy === 100 && correct > 0) {
        const newPerfectCount = parseInt(localStorage.getItem('flagx-perfectquizzes') || 0) + 1;
        localStorage.setItem('flagx-perfectquizzes', newPerfectCount);
        if (isRealUser(auth.currentUser)) setDoc(doc(db, "users", auth.currentUser.uid), { perfectQuizzes: newPerfectCount }, { merge: true }).catch(e => console.error('Perfect sync error:', e));
        setTimeout(() => fireConfetti(), 250);
    }
    evaluateAchievements();
    showScreen('results-screen');
        
    if (newLevel > oldLevel && currentQuiz.score > 0) {
        setTimeout(() => {
            const levelModal = document.getElementById('level-up-modal');
            const display = document.getElementById('new-level-display');
            if (display) display.textContent = `Lv. ${newLevel}`;
            if (levelModal) { levelModal.classList.add('active'); document.body.classList.add('modal-open'); }
        }, 600);
    }
}
function animateCounter(element, targetValue, duration = 1200) {
    const startTime = performance.now();
    const easeOut = t => 1 - Math.pow(1 - t, 3);
    function update(currentTime) {
        const elapsed = currentTime - startTime;
        const progress = Math.min(elapsed / duration, 1);
        const current = Math.floor(easeOut(progress) * targetValue);
        element.textContent = current;
        if (progress < 1) requestAnimationFrame(update);
        else element.textContent = targetValue;
    }
    requestAnimationFrame(update);
}
// ============================================================================
// 13. STREAK & NOTIFICATIONS
// ============================================================================
function getStreakMultiplier() {
    const streak = parseInt(localStorage.getItem('flagx-streak') || 0);
    if (streak >= 30) return 2.0;
    if (streak >= 14) return 1.5;
    if (streak >= 7) return 1.25;
    return 1.0;
}
function updateStreak() {
    const today = new Date().toDateString();
    const lastPlayed = localStorage.getItem('flagx-last-played');
    let streak = parseInt(localStorage.getItem('flagx-streak') || 0);
    if (lastPlayed === today) { /* No change */ } 
    else {
        const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1);
        if (lastPlayed === yesterday.toDateString()) streak++;
        else streak = 1;
        
        localStorage.setItem('flagx-last-played', today);
        localStorage.setItem('flagx-streak', streak);
        const bestStreakSoFar = Math.max(streak, parseInt(localStorage.getItem('flagx-beststreak') || 0));
        localStorage.setItem('flagx-beststreak', bestStreakSoFar);
        if (auth.currentUser && db) {
            const userRef = doc(db, "users", auth.currentUser.uid);
            setDoc(userRef, { streak: streak, lastActive: new Date() }, { merge: true }).catch(e => console.error("Streak sync error:", e));
        }
        const milestones = [7, 14, 30];
        if (milestones.includes(streak)) setTimeout(() => showStreakMilestoneModal(streak), 1200);
        if (streak === 1 && 'Notification' in window && Notification.permission !== 'granted') setTimeout(() => requestNotificationPermission(), 2500);
    }
    displayStreak();
}
function showStreakMilestoneModal(streak) {
    const modal = document.getElementById('streak-milestone-modal');
    const titleEl = document.getElementById('streak-milestone-title');
    const subEl = document.getElementById('streak-milestone-sub');
    const bonusEl = document.getElementById('streak-milestone-bonus');
    const bonusSubEl = document.getElementById('streak-milestone-bonus-sub');
    if (!modal) return;
    let multiplierText = ''; let subText = ''; const lang = settings.language;
    if (streak >= 30) { multiplierText = '+100% XP Bonus!'; subText = translations[lang].streakLegendary || 'Legendary dedication! 🏆'; } 
    else if (streak >= 14) { multiplierText = '+50% XP Bonus!'; subText = translations[lang].streakOnFire || "You're on fire! Keep it going!"; } 
    else { multiplierText = '+25% XP Bonus!'; subText = translations[lang].streakWeekly || 'One week streak! Amazing consistency!'; }
    if (titleEl) titleEl.textContent = `🔥 ${streak}-Day Streak!`;
    if (subEl) subEl.textContent = subText;
    if (bonusEl) bonusEl.textContent = multiplierText;
    if (bonusSubEl) bonusSubEl.textContent = translations[lang].streakBonusSub || 'Applied to all quiz XP while streak lasts';
    modal.classList.add('active'); document.body.classList.add('modal-open');
}
function displayStreak() {
    const streak = parseInt(localStorage.getItem('flagx-streak') || 0);
    const labelEl = document.querySelector('[data-translate-key="dayStreak"]');
    if (labelEl && settings.language === 'en') labelEl.textContent = streak === 1 ? 'day streak' : 'days streak';
    const el = document.getElementById('streak-display');
    const countEl = document.getElementById('streak-count');
    if (countEl) countEl.textContent = streak;
    if (el) { el.classList.remove('hidden'); el.classList.toggle('streak-zero', streak < 1); } // streak 0: tetap tampil, abu-abu
    syncDesktopProfileCard();
}
function checkDailyStreakReset() {
    const lastPlayedStr = localStorage.getItem('flagx-last-played');
    if (!lastPlayedStr) return;
    const lastDate = new Date(lastPlayedStr); lastDate.setHours(0,0,0,0);
    const today = new Date(); today.setHours(0,0,0,0);
    const diffTime = today - lastDate;
    const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));
    if (diffDays > 1) { 
        localStorage.setItem('flagx-streak', '0');
        if (auth.currentUser && db) {
            const userRef = doc(db, "users", auth.currentUser.uid);
            setDoc(userRef, { streak: 0 }, { merge: true }).catch(console.error);
        }
    }
}
async function registerFcmToken() {
    if (!messaging) return;
    try {
        const swReg = await navigator.serviceWorker.getRegistration('/') || await navigator.serviceWorker.register('./sw.js');
        const fcmToken = await getToken(messaging, {
            vapidKey: 'BJtkShXcEt08JLoqf-wUns7ccTQBr85arowvbY7Q2KjLM46Od9GH5YgM7jMHwd-m0aACaZjQfh0YyzauN0jeMw4',
            serviceWorkerRegistration: swReg
        });
        if (fcmToken && auth.currentUser) {
            await setDoc(doc(db, "users_private", auth.currentUser.uid), {
                fcmToken      : fcmToken,
                fcmUpdatedAt  : new Date(),
                origin        : window.location.origin
            }, { merge: true });
        }
        onMessage(messaging, (payload) => {
            showToast(`🔥 ${payload.data?.title}: ${payload.data?.body}`);
        });
    } catch (error) {
        console.error('FCM registration error:', error);
    }
}
async function requestNotificationPermission() {
    const notifModal = document.getElementById('notification-modal');
    if (notifModal) notifModal.classList.add('active');
    document.getElementById('accept-notif-btn').onclick = async () => {        
        if (notifModal) notifModal.classList.remove('active');
        if (!('Notification' in window)) return;
        try {
            const permission = await Notification.requestPermission();
            if (permission !== 'granted') {
                // Status masih 'default' (bukan 'denied') = kemungkinan besar tap-nya
                // gak kehitung karena keblokir overlay app lain, bukan user sengaja nolak.
                if (permission === 'default') {
                    document.getElementById('notif-overlay-blocked-modal')?.classList.add('active');
                    document.body.classList.add('modal-open');
                }
                return;
            }
            // Update dot & toast SEGERA setelah izin diberikan — jangan digantungkan pada
            // keberhasilan registrasi FCM token, karena itu bisa gagal karena banyak faktor
            // di luar kendali (dukungan browser, jaringan, dll).
            const lang = settings.language;
            updateNotificationBellUI();
            showToast(translations[lang].notifGrantedTitle || '🔔 Notifications enabled!');
            await registerFcmToken();
        } catch (error) {
            console.error('FCM registration error:', error);
        }
    };
    document.getElementById('decline-notif-btn').onclick = () => {       
        if (notifModal) notifModal.classList.remove('active');
    };
}
// ============================================================================
// 14. HISTORY & SHARE CARD
// ============================================================================
function saveQuizToHistory(data) {
    const KEY = 'flagx-quiz-history'; let history = [];
    try { history = JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (e) { history = []; }
    history.unshift(data);
    if (history.length > 100) history = history.slice(0, 100);
    localStorage.setItem(KEY, JSON.stringify(history));
}
function showQuizHistory() { renderQuizHistory(); showScreen('history-screen'); }
function renderQuizHistory() {
    const list = document.getElementById('history-list');
    if (!list) return;
    const KEY = 'flagx-quiz-history'; let history = [];
    try { history = JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (e) {}
    history = history.map(h => h.mode === 'pickFlag' ? { ...h, mode: 'classic', reverse: true } : h);
    const filterMode = historyActiveFilter || 'all';
    const sortMode = historyActiveSort || 'newest';
    if (filterMode === 'n2f') history = history.filter(h => h.reverse);
    else if (filterMode !== 'all') history = history.filter(h => (h.mode || 'classic') === filterMode);
    if (sortMode === 'highest') history = [...history].sort((a, b) => (b.score || 0) - (a.score || 0));
    
    if (history.length === 0) {
        list.innerHTML = `
            <div class="history-empty-state col-span-full text-center py-12 text-subtle flex flex-col items-center justify-center animate-fadeIn w-full mt-8">
                <i class="fa-solid fa-clock-rotate-left text-5xl mb-4 opacity-40"></i>
                <p class="font-bold text-xl mb-1">${translations[settings.language].historyEmptyTitle || 'No History Yet'}</p>
                <p class="text-sm">${translations[settings.language].historyEmptyDesc || 'Play your first quiz and become a flag master!'}</p>
            </div>`;
        return;
    }
    const modeInfo = { 
        classic: { color: '#7B47F5', icon: 'fa-globe' }, trueFalse: { color: '#14B8A6', icon: 'fa-circle-check' }, blurReveal: { color: '#6366F1', icon: 'fa-eye' }, subdivision: { color: '#D946EF', icon: 'fa-building-flag' }, oddOneOut: { color: '#0EA5E9', icon: 'fa-puzzle-piece' }, continent: { color: '#28a745', icon: 'fa-map' }, capitalGuess: { color: '#15B4CC', icon: 'fa-building-columns' },
        yearGuess: { color: '#f59e0b', icon: 'fa-calendar-days' }, timeAttack: { color: '#3b82f6', icon: 'fa-stopwatch' }, survival: { color: '#84CC16', icon: 'fa-heart-pulse' },
        combo: { color: '#dc3545', icon: 'fa-bomb' }, bookmarks: { color: '#EC41B1', icon: 'fa-bookmark' },
        daily: { color: '#eab308', icon: 'fa-calendar-check' }
    };
    list.innerHTML = history.map((h, i) => {
        const dt = new Date(h.date);
        const locale = settings.language === 'en' ? 'en-US' : 'id-ID';
        const dateStr = dt.toLocaleDateString(locale, { day: 'numeric', month: 'short' });
        const timeStr = dt.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }).replace('.', ':');
        const currentMode = h.mode ? (h.mode.charAt(0).toLowerCase() + h.mode.slice(1)) : 'classic';
        const info = modeInfo[currentMode] || modeInfo[h.mode] || { color: '#7B47F5', icon: 'fa-gamepad' };
        let modeName = h.mode ? h.mode.replace(/([A-Z])/g, ' $1').trim() : 'Classic'; modeName = modeName.charAt(0).toUpperCase() + modeName.slice(1);
        modeName = ({ trueFalse: 'True / False', subdivision: 'Showdown' })[h.mode] || modeName;
        const modeLabel = modeName + (h.reverse ? ' <i class="fa-solid fa-right-left text-[9px] opacity-80"></i>' : '');
        const acc = parseFloat(h.accuracy) || 0;
        let badge = acc >= 90 ? '<i class="fa-solid fa-star text-yellow-400 text-xs drop-shadow-md"></i>' : acc >= 70 ? '<i class="fa-solid fa-fire text-orange-500 text-xs drop-shadow-md"></i>' : '';
        return `
        <div class="bg-[var(--card-bg-color)] border border-[var(--card-border-color)] rounded-xl p-4 text-left animate-fadeIn shadow-[0_4px_15px_rgba(0,0,0,0.1)] relative overflow-hidden group hover:border-[var(--primary-color)] active:border-[var(--primary-color)] hover:-translate-y-0.5 active:-translate-y-0.5 transition-all duration-300">
            <div class="absolute left-0 top-0 bottom-0 w-1.5 opacity-90" style="background-color: ${info.color};"></div>
            <div class="pl-2">
                <div class="flex justify-between items-center mb-3">
                    <div class="flex items-center gap-2"><span class="flex items-center gap-1.5 text-[10px] font-bold px-2.5 py-1 rounded-full uppercase tracking-wider shadow-sm" style="background:${info.color}1a; color:${info.color}; border: 1px solid ${info.color}40;"><i class="fa-solid ${info.icon}"></i> ${modeLabel}</span>${badge}</div>
                    <div class="text-right leading-tight"><span class="text-xs font-bold text-[var(--text-color)] block">${dateStr}</span><span class="text-[10px] text-[var(--subtle-text-color)] font-medium">${timeStr}</span></div>
                </div>
                <div class="flex justify-between items-end mt-2">
                    <div><p class="text-[9px] text-[var(--subtle-text-color)] font-bold uppercase tracking-wider mb-0.5">Total XP</p><div class="text-2xl font-black bg-clip-text text-transparent bg-gradient-to-r from-[var(--primary-color)] to-[#a78bfa]">+${h.score || 0}</div></div>
                    <div class="flex gap-1.5">
                        <div class="flex flex-col items-center justify-center rounded-md px-2 py-1 min-w-[38px]" style="background: rgba(40, 167, 69, 0.1); border: 1px solid rgba(40, 167, 69, 0.2);"><i class="fa-solid fa-check text-[10px] mb-0.5" style="color: #28a745;"></i><span class="font-bold text-xs" style="color: #28a745;">${h.correct || 0}</span></div>
                        <div class="flex flex-col items-center justify-center rounded-md px-2 py-1 min-w-[38px]" style="background: rgba(220, 53, 69, 0.1); border: 1px solid rgba(220, 53, 69, 0.2);"><i class="fa-solid fa-xmark text-[10px] mb-0.5" style="color: #dc3545;"></i><span class="font-bold text-xs" style="color: #dc3545;">${h.wrong || 0}</span></div>
                        <div class="flex flex-col items-center justify-center rounded-md px-2 py-1 min-w-[38px]" style="background: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.2);"><i class="fa-solid fa-bullseye text-[10px] mb-0.5" style="color: #f59e0b;"></i><span class="font-bold text-xs" style="color: #f59e0b;">${h.accuracy || 0}%</span></div>
                        ${h.avgTime ? `<div class="flex flex-col items-center justify-center rounded-md px-2 py-1 min-w-[38px]" style="background: rgba(59, 130, 246, 0.1); border: 1px solid rgba(59, 130, 246, 0.2);"><i class="fa-solid fa-stopwatch text-[10px] mb-0.5" style="color: #3b82f6;"></i><span class="font-bold text-xs" style="color: #3b82f6;">${h.avgTime}s</span></div>` : ''}
                    </div>
                </div>
            </div>
        </div>`;
    }).join('');
}
// SESUDAH
function renderMissedFlags(missed) {
    const grid = document.getElementById('missed-flags-grid');
    const emptyState = document.getElementById('missed-flags-empty');
    const countBadge = document.getElementById('missed-flags-count-badge');
    if (!grid) return;
    const hasMissed = !!(missed && missed.length > 0);
    if (countBadge) {
        countBadge.textContent = hasMissed ? missed.length : '';
        countBadge.classList.toggle('hidden', !hasMissed);
    }
    grid.innerHTML = '';
    if (hasMissed) {
        if (emptyState) emptyState.classList.add('hidden');
        grid.classList.remove('hidden');
        missed.forEach(item => {
            const card = document.createElement('div');
            card.className = 'card lib-flag-card rounded-lg p-2 text-center flex flex-col items-center animate-fadeIn relative overflow-hidden';
            card.innerHTML = `
                <div class="flag-wrapper mb-2 bg-[var(--secondary-color)] rounded overflow-hidden w-full aspect-[3/2] flex items-center justify-center">
                    <div class="flag-img-frame">
                        <img src="${item.flag}" alt="${item.name} flag" class="flag-img w-full h-full object-cover" loading="lazy" onerror="this.onerror=null;this.src='https://placehold.co/600x400?text=No+Image';">
                    </div>
                </div>
                <div class="flex-grow flex flex-col justify-center py-1 w-full">
                    <div class="flex flex-col w-full px-1">
                        <p class="font-semibold text-[13px] leading-tight break-words line-clamp-2">${item.name}</p>
                    </div>
                </div>`;
            grid.appendChild(card);
        });
    } else {
        grid.classList.add('hidden');
        if (emptyState) emptyState.classList.remove('hidden');
    }
}
// ============================================================================
// FITUR SHARE CARD (HYBRID CANVAS API)
// ============================================================================
// Helper untuk membuat kotak dengan sudut melengkung
function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (ctx.roundRect) {
        ctx.roundRect(x, y, w, h, r);
    } else {
        ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
        ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
        ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
        ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
    }
}
// ============================================================================
// SHARE CARDS · kerangka bersama + kartu Starter Flags + kartu Hasil Kuis
// ----------------------------------------------------------------------------
// FILE INI MENGGANTIKAN share-card-starter.js (kalau sudah ditempel, ganti seluruh blok itu).
//
// CARA PASANG (script.js):
//   1. HAPUS fungsi lama:  drawStarterShareCard()  starterShareData()  generateShareCard()
//      (generateShareCard = seluruh fungsi dari komentar "Fungsi Utama" sampai kurung penutupnya)
//   2. JANGAN hapus roundRect(): masih dipakai semua kartu
//   3. Tempel seluruh isi file ini di tempat generateShareCard dulu berada
//   4. card-template.png tidak dipakai lagi
//
// STRUKTUR:
//   drawShareBase()          latar + sinar + konfeti + frame + medali + pill emas + judul
//   drawShareStars()         3 koin bintang + verdict
//   drawShareRewardRow()     baris XP besar + level (dipakai kedua kartu)
//   shareGlass / shareTileGrid / shareTile / shareDivider   komponen panel
//   drawStarterShareCard()   Starter = base + bintang + hadiah + 3 tile + album bendera
//   drawResultShareCard()    Hasil kuis = base (medali bintang) + bintang + XP + 4 tile (2x2)
//   generateShareCard()      pintu masuk lama (shareScore() memanggil ini), sekarang memakai kartu baru
// ============================================================================
const SHARE_W = 1080;
const SHARE_H = 1440;
const SHARE_FONT = '"Fredoka", "Poppins", sans-serif';
const SHARE_EDGE = 0;                                  // tepi-bawah 3D pada tile (px). 0 = flat, 5 = mirip layar asli
const SHARE_PANEL_X = 90;
const SHARE_PANEL_W = SHARE_W - SHARE_PANEL_X * 2;     // 900

// ---------------------------------------------------------------- util kecil
function shareSpacing(ctx, px) { if ('letterSpacing' in ctx) ctx.letterSpacing = px + 'px'; }
// letterSpacing menambah jarak SETELAH huruf terakhir juga, jadi teks rata-tengah bergeser ke kiri sebesar px/2
const shareCenterX = (x, spacing) => x + spacing / 2;

function shareFit(ctx, txt, maxW, size, weight = 700, minPx = 20) {
    let px = size;
    ctx.font = `${weight} ${px}px ${SHARE_FONT}`;
    while (px > minPx && ctx.measureText(txt).width > maxW) { px -= 2; ctx.font = `${weight} ${px}px ${SHARE_FONT}`; }
    return px;
}
// teks terjemahan: bahasa aktif -> Inggris
function shareTx(key) {
    const t = translations[settings.language];
    return (t && t[key]) || translations.en[key] || '';
}
function shareStarPath(ctx, x, y, R) {
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? R * 0.46 : R;
        ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    }
    ctx.closePath();
}
// Kotak solid; edgePx > 0 menggambar tepi-bawah berwarna (efek 3D)
function sharePlate(ctx, x, y, w, h, r, fill, edgeColor, edgePx) {
    if (edgePx && edgeColor) { roundRect(ctx, x, y + edgePx, w, h, r); ctx.fillStyle = edgeColor; ctx.fill(); }
    roundRect(ctx, x, y, w, h, r);
    ctx.fillStyle = fill;
    ctx.fill();
}
// Panel kaca gelap (sama dengan .sfr-panel / .sfr-coll di layar asli)
function shareGlass(ctx, x, y, w, h) {
    roundRect(ctx, x, y, w, h, 44);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.3)';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.stroke();
}
// Tile statistik: latar gelap, bingkai ungu, sisi bawah berwarna (= .sfr-tile). Font ikut tinggi tile.
function shareTile(ctx, x, y, w, h, color, value, label) {
    const R = 26, B = 9;
    if (SHARE_EDGE) { roundRect(ctx, x, y + SHARE_EDGE, w, h, R); ctx.fillStyle = '#0D091C'; ctx.fill(); }
    roundRect(ctx, x, y, w, h, R); ctx.fillStyle = '#4B36A0'; ctx.fill();
    ctx.save();
    roundRect(ctx, x, y, w, h, R); ctx.clip();
    ctx.fillStyle = color; ctx.fillRect(x, y + h - B, w, B);
    ctx.restore();
    roundRect(ctx, x + 3, y + 3, w - 6, h - 3 - B, R - 3); ctx.fillStyle = '#1B1433'; ctx.fill();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    shareFit(ctx, value, w - 28, Math.round(h * 0.49));
    ctx.fillStyle = '#ffffff';
    ctx.fillText(value, x + w / 2, y + (h - B) * 0.4);
    const lab = label.toUpperCase(), lpx = Math.round(h * 0.19), ls = lpx * 0.07;
    shareSpacing(ctx, ls);
    shareFit(ctx, lab, w - 24, lpx, 700, 14);
    ctx.fillStyle = '#C9C2E8';
    ctx.fillText(lab, shareCenterX(x + w / 2, ls), y + h - B - lpx);
    shareSpacing(ctx, 0);
}
// Susunan tile dalam grid di dalam panel. tiles: [{ c: warna, v: nilai, l: label }]. Return: Y bawah grid
function shareTileGrid(ctx, top, tiles, cols, tileH, gap = 14) {
    const tw = (SHARE_PANEL_W - 40 - gap * (cols - 1)) / cols;
    const rows = Math.ceil(tiles.length / cols);
    tiles.forEach((t, i) => {
        shareTile(ctx, SHARE_PANEL_X + 20 + (i % cols) * (tw + gap), top + Math.floor(i / cols) * (tileH + gap), tw, tileH, t.c, t.v, t.l);
    });
    return top + rows * tileH + (rows - 1) * gap;
}
function shareDivider(ctx, y) {
    ctx.save();
    ctx.setLineDash([12, 10]); ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.beginPath(); ctx.moveTo(SHARE_PANEL_X + 28, y); ctx.lineTo(SHARE_PANEL_X + SHARE_PANEL_W - 28, y); ctx.stroke();
    ctx.restore();
}
// Baris hadiah (tinggi 148 * k): kiri = XP besar emas, kanan = chip LEVEL UP atau badge level + bar.
// k = skala (1 = ukuran asli Starter; kartu Hasil memakai k > 1 supaya bagian atas lebih lega).
// Sisi kanan (level) hanya membesar separuh dari k supaya tidak menabrak angka XP.
function drawShareRewardRow(ctx, y, { xp, lp, leveledTo = null, k = 1 }) {
    const F = SHARE_FONT, L = SHARE_PANEL_X + 40, R = SHARE_PANEL_X + SHARE_PANEL_W - 40;
    const kr = 1 + (k - 1) * 0.6, r = Math.round;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = `700 ${r(24 * kr)}px ${F}`; shareSpacing(ctx, 3);
    ctx.fillStyle = '#DDD6FE';
    ctx.fillText(shareTx('resultsFinalScore').toUpperCase(), L, y + 32 * k);
    shareSpacing(ctx, 0);

    const num = '+' + Number(xp).toLocaleString();
    const maxL = 420 + (k - 1) * 50;
    let big = r(90 * k), nw;
    do { ctx.font = `700 ${big}px ${F}`; nw = ctx.measureText(num).width; big -= 4; } while (nw + 12 + 64 > maxL && big > 46);
    big += 4;
    const xg = ctx.createLinearGradient(0, y + 56 * k, 0, y + 144 * k);
    xg.addColorStop(0.1, '#FFF3B0'); xg.addColorStop(0.55, '#FACC15'); xg.addColorStop(1, '#F59E0B');
    ctx.save();
    ctx.shadowColor = '#92400E'; ctx.shadowOffsetY = 5;
    ctx.fillStyle = xg;
    ctx.fillText(num, L, y + 100 * k);
    ctx.font = `700 ${Math.round(big * 0.42)}px ${F}`;
    ctx.fillText('XP', L + nw + 12, y + 100 * k + big * 0.16);
    ctx.restore();

    ctx.textAlign = 'center';
    if (leveledTo) {
        ctx.font = `700 ${r(24 * kr)}px ${F}`; shareSpacing(ctx, 2);
        const chip = shareTx('levelUpInfo');
        const ch = r(46 * kr), ct = y + 28 * k;
        const cw = ctx.measureText(chip).width + 52, chx = R - cw;
        roundRect(ctx, chx, ct, cw, ch, ch / 2);
        const lg = ctx.createLinearGradient(chx, 0, chx + cw, 0);
        lg.addColorStop(0, '#7B47F5'); lg.addColorStop(1, '#EC41B1');
        ctx.fillStyle = lg; ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.fillText(chip, shareCenterX(chx + cw / 2, 2), ct + ch / 2 + 1);
        shareSpacing(ctx, 0);
        ctx.textAlign = 'right';
        ctx.font = `700 ${r(44 * kr)}px ${F}`; ctx.fillStyle = '#FDE047';
        ctx.fillText(`Lv. ${leveledTo.from} → Lv. ${leveledTo.to}`, R, y + 110 * k);
    } else {
        const txt = lp.level >= 50 ? shareTx('maxLevelReached') : `${lp.currentXPInLevel.toLocaleString()} / ${lp.nextLevelXPThreshold.toLocaleString()} XP`;
        const bw = r(330 + (kr - 1) * 150), bx = R - bw;
        ctx.font = `700 ${r(26 * kr)}px ${F}`;
        const bdg = `Lv. ${lp.level}`;
        const bgw = ctx.measureText(bdg).width + 36;
        const bh = r(42 * kr), bt = y + 34 * k, cyy = bt + bh / 2 + 1;
        sharePlate(ctx, bx, bt, bgw, bh, bh / 2, '#FACC15', '#A16207', 3);
        ctx.textAlign = 'center'; ctx.fillStyle = '#422006';
        ctx.fillText(bdg, bx + bgw / 2, cyy);
        ctx.textAlign = 'right'; ctx.fillStyle = '#E4DDFF';
        shareFit(ctx, txt, bw - bgw - 16, r(24 * kr), 600, 16);
        ctx.fillText(txt, R, cyy);
        const th = r(22 * kr), tt = y + 94 * k;
        roundRect(ctx, bx, tt, bw, th, th / 2); ctx.fillStyle = '#160F2E'; ctx.fill();
        ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,0.2)'; ctx.stroke();
        const fw = Math.max(th, (bw - 6) * Math.min(100, lp.percentage) / 100);
        roundRect(ctx, bx + 3, tt + 3, fw, th - 6, (th - 6) / 2);
        const bg2 = ctx.createLinearGradient(bx, 0, bx + bw, 0);
        bg2.addColorStop(0, '#7B47F5'); bg2.addColorStop(1, '#EC41B1');
        ctx.fillStyle = bg2; ctx.fill();
    }
}

// ---------------------------------------------------------------- glyph Font Awesome asli
// Ikon di koin harus IDENTIK dengan <i class="fa-solid fa-xxx"> di layar asli, jadi glyph-nya dibaca
// langsung dari CSS Font Awesome yang sudah dimuat halaman (versi apa pun) lalu digambar dengan fontnya.
function shareFaGlyph(cls) {
    try {
        const i = document.createElement('i');
        i.className = 'fa-solid ' + cls;
        i.style.cssText = 'position:absolute;left:-9999px;top:-9999px;visibility:hidden';
        document.body.appendChild(i);
        const cs = getComputedStyle(i, '::before');
        const m = (cs.content || '').match(/^["']([^"']+)["']/);
        const fam = cs.fontFamily, wt = cs.fontWeight;
        document.body.removeChild(i);
        return m ? { ch: m[1], fam, wt } : null;
    } catch (e) { return null; }
}
// Menggambar glyph di (0,0) ctx saat ini. Return false kalau font belum siap -> pemanggil pakai gambar cadangan.
function shareDrawFa(ctx, cls, size) {
    const g = shareFaGlyph(cls);
    if (!g) return false;
    const font = `${g.wt} ${size}px ${g.fam}`;
    if (document.fonts && document.fonts.check && !document.fonts.check(font, g.ch)) return false;
    ctx.font = font;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(g.ch, 0, 0);
    return true;
}
function shareLoadIcons() {
    if (!(document.fonts && document.fonts.load)) return Promise.resolve();
    return Promise.all(['fa-seedling', 'fa-star'].map(cls => {
        const g = shareFaGlyph(cls);
        return g ? document.fonts.load(`${g.wt} 25px ${g.fam}`, g.ch).catch(() => {}) : null;
    }));
}

// ---------------------------------------------------------------- medali (rosette + 2 pita), koordinat lokal 110x106
// Setara .sfr-medal di layar asli. s = skala (2.2 => ~22% lebar kartu). icon: 'sprout' | 'star'
function drawShareMedal(ctx, cx, top, s, icon = 'sprout') {
    ctx.save();
    ctx.translate(cx - 55 * s, top);
    ctx.scale(s, s);

    // pita: dua kaki melebar ke luar dari balik segel, ujung bertakik
    [19, -19].forEach(deg => {
        ctx.save();
        ctx.translate(55, 46);
        ctx.rotate(deg * Math.PI / 180);
        const tail = () => {
            ctx.beginPath();
            ctx.moveTo(-13, 0); ctx.lineTo(13, 0); ctx.lineTo(13, 74); ctx.lineTo(0, 62.2); ctx.lineTo(-13, 74);
            ctx.closePath();
        };
        ctx.translate(0, 3.5); tail(); ctx.fillStyle = '#831843'; ctx.fill(); ctx.translate(0, -3.5);
        tail();
        const g = ctx.createLinearGradient(-13, 0, 13, 0);   // dua nada: hapus 2 baris addColorStop tengah kalau mau polos
        g.addColorStop(0, '#F9A8D4'); g.addColorStop(0.5, '#F9A8D4');
        g.addColorStop(0.5, '#EC4899'); g.addColorStop(1, '#EC4899');
        ctx.fillStyle = g; ctx.fill();
        ctx.restore();
    });

    // segel emas bergerigi (48 titik, selang-seling)
    const scallop = (oy) => {
        ctx.beginPath();
        for (let i = 0; i < 48; i++) {
            const a = -Math.PI / 2 + i * Math.PI / 24, r = i % 2 ? 34.7 : 38.5;
            ctx.lineTo(55 + Math.cos(a) * r, 53.5 + oy + Math.sin(a) * r);
        }
        ctx.closePath();
    };
    scallop(5); ctx.fillStyle = '#A16207'; ctx.fill();
    scallop(0);
    const sg = ctx.createLinearGradient(16.5, 15, 93.5, 92);
    sg.addColorStop(0, '#FFE98A'); sg.addColorStop(0.48, '#FACC15'); sg.addColorStop(1, '#F59E0B');
    ctx.fillStyle = sg; ctx.fill();

    // koin
    const cg = ctx.createRadialGradient(47, 44, 2, 55, 53.5, 28.5);
    cg.addColorStop(0, '#FFF7C2'); cg.addColorStop(0.55, '#FACC15'); cg.addColorStop(1, '#F59E0B');
    ctx.beginPath(); ctx.arc(55, 53.5, 28.5, 0, Math.PI * 2); ctx.fillStyle = cg; ctx.fill();
    ctx.beginPath(); ctx.arc(55, 53.5, 26.5, 0, Math.PI * 2); ctx.lineWidth = 4; ctx.strokeStyle = '#D97706'; ctx.stroke();
    ctx.save();
    ctx.beginPath(); ctx.arc(55, 53.5, 19.5, 0, Math.PI * 2);
    ctx.lineWidth = 1.6; ctx.lineCap = 'round'; ctx.setLineDash([0.1, 3.4]); ctx.strokeStyle = 'rgba(124, 45, 18, 0.4)'; ctx.stroke();
    ctx.restore();

    // ikon di koin
    ctx.save();
    ctx.translate(55, 53.5);
    ctx.fillStyle = '#7C2D12'; ctx.strokeStyle = '#7C2D12'; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    // utama: glyph Font Awesome 25px (= .sfr-coin di layar asli). Cadangan di bawah dipakai hanya bila fontnya belum siap.
    if (shareDrawFa(ctx, icon === 'star' ? 'fa-star' : 'fa-seedling', 25)) {
        // selesai
    } else if (icon === 'star') {
        shareStarPath(ctx, 0, 1, 17); ctx.fill(); ctx.lineWidth = 3; ctx.stroke();
    } else {
        ctx.scale(0.95, 0.95);
        ctx.lineWidth = 3.4;
        ctx.beginPath(); ctx.moveTo(0, 15); ctx.quadraticCurveTo(1, 5, 0, -3); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, 2); ctx.bezierCurveTo(-4, -12, -14, -13, -17, -9); ctx.bezierCurveTo(-16, 0, -8, 5, 0, 2); ctx.fill();
        ctx.beginPath(); ctx.moveTo(0, -3); ctx.bezierCurveTo(3, -17, 13, -19, 17, -15); ctx.bezierCurveTo(16, -5, 8, 0, 0, -3); ctx.fill();
    }
    ctx.restore();
    ctx.restore();
}

// ---------------------------------------------------------------- BASE: dipakai SEMUA kartu share
// Mengembalikan { cx, bottom } = titik Y tepat di bawah judul; konten kartu mulai dari sini.
function drawShareBase(ctx, { kicker = '', title = '', medalIcon = 'sprout' } = {}) {
    const W = SHARE_W, H = SHARE_H, cx = W / 2;
    const MEDAL_S = 2.2, MEDAL_TOP = 30;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // latar: ungu pekat + titik-titik
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#4B2FB8'); bg.addColorStop(0.5, '#3A2394'); bg.addColorStop(1, '#6B2A9E');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    for (let x = 30; x < W; x += 36) for (let y = 30; y < H; y += 36) ctx.fillRect(x, y, 3, 3);

    // sinar, pusatnya = pusat segel medali
    ctx.save();
    ctx.translate(cx, MEDAL_TOP + 53.5 * MEDAL_S);
    const rays = ctx.createRadialGradient(0, 0, 0, 0, 0, 900);
    rays.addColorStop(0, 'rgba(255,255,255,0.22)'); rays.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = rays;
    for (let i = 0; i < 15; i++) {
        const a0 = i * 24 * Math.PI / 180, a1 = a0 + 9 * Math.PI / 180;
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, 900, a0, a1); ctx.closePath(); ctx.fill();
    }
    ctx.restore();

    // konfeti: hanya di margin kiri/kanan supaya tidak menabrak panel
    [[120, 150, 8, '#FACC15'], [940, 110, 7, '#F472B6'], [150, 420, 6, '#22D3EE'], [930, 400, 8, '#C4B5FD'],
     [62, 640, 7, '#FACC15'], [1020, 720, 6, '#F472B6'], [62, 1010, 8, '#22D3EE'], [1020, 1090, 7, '#FACC15'],
     [300, 70, 6, '#ffffff'], [790, 230, 6, '#ffffff'], [60, 1260, 7, '#F472B6'], [1018, 1310, 6, '#FACC15']
    ].forEach(([x, y, r, c]) => { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = c; ctx.fill(); });

    // frame
    roundRect(ctx, 28, 28, W - 56, H - 56, 56);
    ctx.lineWidth = 8; ctx.strokeStyle = '#8B6CF7'; ctx.stroke();

    // medali
    drawShareMedal(ctx, cx, MEDAL_TOP, MEDAL_S, medalIcon);

    // pill emas solid (sama dengan .sfr-kicker)
    const pillTop = MEDAL_TOP + 118 * MEDAL_S + 8, pillH = 50;
    if (kicker) {
        ctx.font = `700 26px ${SHARE_FONT}`;
        shareSpacing(ctx, 3);
        const label = kicker.toUpperCase();
        const pw = ctx.measureText(label).width + 68;
        sharePlate(ctx, cx - pw / 2, pillTop, pw, pillH, pillH / 2, '#FACC15', '#A16207', 4);
        ctx.fillStyle = '#422006';
        ctx.fillText(label, shareCenterX(cx, 3), pillTop + pillH / 2 + 1);
        shareSpacing(ctx, 0);
    }

    // judul
    const titleY = pillTop + pillH + 14 + 50;
    const tpx = shareFit(ctx, title, 900, 90);
    const tg = ctx.createLinearGradient(0, titleY - tpx / 2, 0, titleY + tpx / 2);
    tg.addColorStop(0, '#ffffff'); tg.addColorStop(0.45, '#ffffff'); tg.addColorStop(1, '#E8A5F8');
    ctx.save();
    ctx.shadowColor = 'rgba(28,12,80,0.9)'; ctx.shadowOffsetY = 6;
    ctx.fillStyle = tg; ctx.fillText(title, cx, titleY);
    ctx.restore();
    return { cx, bottom: titleY + tpx / 2 + 6 };
}

// ---------------------------------------------------------------- 3 koin bintang + verdict. Return: Y di bawah verdict
function shareStarCoin(ctx, x, y, R, on, tilt) {
    ctx.save();
    ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2);
    if (on) {
        ctx.save(); ctx.translate(0, 5); ctx.fillStyle = '#A16207'; ctx.fill(); ctx.restore();   // tepi bawah
        const g = ctx.createRadialGradient(x - R * 0.3, y - R * 0.4, R * 0.1, x, y, R);
        g.addColorStop(0, '#FFF7C2'); g.addColorStop(0.55, '#FACC15'); g.addColorStop(1, '#F59E0B');
        ctx.shadowColor = 'rgba(250,204,21,0.35)'; ctx.shadowBlur = 24;
        ctx.fillStyle = g;
    } else {
        ctx.fillStyle = '#160F2E';
    }
    ctx.fill();
    ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0;
    ctx.beginPath(); ctx.arc(x, y, R - 2, 0, Math.PI * 2);
    ctx.lineWidth = 4; ctx.strokeStyle = on ? '#D97706' : 'rgba(255,255,255,0.14)'; ctx.stroke();
    ctx.translate(x, y + 1); ctx.rotate(tilt);
    shareStarPath(ctx, 0, 0, R * 0.58);
    const c = on ? '#7C2D12' : 'rgba(255,255,255,0.16)';
    ctx.fillStyle = c; ctx.fill();
    ctx.lineJoin = 'round'; ctx.lineWidth = R * 0.13; ctx.strokeStyle = c; ctx.stroke();
    ctx.restore();
}
function drawShareStars(ctx, cx, top, stars, verdict, f = 1) {   // f = skala (kartu Hasil memakai f > 1)
    const yc = top + 56 * f;
    [[-170, 44, 14, -0.17], [0, 56, 0, 0], [170, 44, 14, 0.17]].forEach(([dx, R, dy, tilt], i) => {
        shareStarCoin(ctx, cx + dx * f, yc + dy * f, R * f, i < stars, tilt);
    });
    const vy = top + (119 + 34) * f;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    shareFit(ctx, verdict, 880, Math.round(44 * f));
    ctx.save();
    ctx.shadowColor = 'rgba(146,64,14,0.75)'; ctx.shadowOffsetY = 4;
    ctx.fillStyle = '#FDE047';
    ctx.fillText(verdict, cx, vy);
    ctx.restore();
    return vy + 24 * f;
}

// ---------------------------------------------------------------- KARTU STARTER FLAGS
// d: dari starterShareData(). imgs: gambar bendera sejajar d.allItems (boleh [] = placeholder dulu)
function drawStarterShareCard(canvas, d, imgs) {
    canvas.width = SHARE_W; canvas.height = SHARE_H;
    const ctx = canvas.getContext('2d');
    const W = SHARE_W, H = SHARE_H, cx = W / 2;
    const px = SHARE_PANEL_X, pw = SHARE_PANEL_W, F = SHARE_FONT;
    const T = (k, v) => starterResultTx(k, v);

    const base = drawShareBase(ctx, { kicker: T('cardKicker'), title: T('cardTitle'), medalIcon: 'sprout' });
    let y = drawShareStars(ctx, cx, base.bottom + 16, d.stars, T('verdict' + d.stars)) + 16;

    // ===== panel hadiah: baris XP / level (atas) + 3 tile (bawah) =====
    const rowH = 148, tileH = 118, tileGap = 14;
    const panelH = rowH + 18 + tileH + 20;
    shareGlass(ctx, px, y, pw, panelH);
    if (d.first) {
        drawShareRewardRow(ctx, y, { xp: STARTER_XP_REWARD, lp: d.lp, leveledTo: d.leveledTo });
    } else {
        // latihan ulang: tanpa XP
        const L = px + 40, R = px + pw - 40;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        ctx.font = `700 40px ${F}`; ctx.fillStyle = '#ffffff';
        ctx.fillText(T('replayLabel'), L, y + 60);
        ctx.font = `600 27px ${F}`; ctx.fillStyle = '#DDD6FE';
        ctx.fillText(T('replaySub'), L, y + 104);
        ctx.textAlign = 'right';
        ctx.font = `700 66px ${F}`; ctx.fillStyle = '#8B85A8';
        ctx.fillText('+0 XP', R, y + 78);
    }
    shareDivider(ctx, y + rowH);

    // tile: bendera · sekali coba · diulang (atau jumlah ronde)
    shareTileGrid(ctx, y + rowH + 18, [
        { c: '#8B6CF7', v: String(d.total), l: starterTx('starterStatFlags') },
        { c: '#22C55E', v: `${d.firstTry}/${d.total}`, l: starterTx('starterStatFirst') },
        d.retried > 0
            ? { c: '#F59E0B', v: String(d.retried), l: T('retried') }
            : { c: '#3B82F6', v: `${d.rounds.length}/${d.rounds.length}`, l: starterTx('starterStatRounds') }
    ], 3, tileH, tileGap);
    y += panelH + 18;

    // ===== panel album: header + grid bendera =====
    const n = d.allItems.length;
    const cols = n <= 12 ? 6 : (n <= 24 ? 8 : 10);
    const gap = 14, gapY = 18, gx = px + 24, gw = pw - 48;
    const slotW = (gw - gap * (cols - 1)) / cols, slotH = slotW * 0.75;
    const rows = Math.ceil(n / cols);
    const headH = 74, collH = headH + rows * slotH + (rows - 1) * gapY + 24;
    shareGlass(ctx, px, y, pw, collH);

    // header: badge bendera ungu + label + chip jumlah
    const hy = y + 38, bs = 52, bxx = px + 24;
    sharePlate(ctx, bxx, hy - bs / 2, bs, bs, 16, '#7B47F5', '#4A2AA6', 4);
    ctx.fillStyle = '#fff';
    ctx.fillRect(bxx + 16, hy - 14, 4, 28);
    roundRect(ctx, bxx + 20, hy - 14, 19, 15, 3); ctx.fill();
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.font = `700 26px ${F}`; shareSpacing(ctx, 3);
    ctx.fillStyle = '#E2E8F0';
    ctx.fillText(starterTx('starterCollection').toUpperCase(), bxx + bs + 16, hy + 1);
    shareSpacing(ctx, 0);
    const chipTxt = d.worldTotal ? `${n}/${d.worldTotal}` : String(n);
    ctx.font = `700 26px ${F}`;
    const chw = ctx.measureText(chipTxt).width + 40;
    roundRect(ctx, px + pw - 24 - chw, hy - 22, chw, 44, 22);
    ctx.fillStyle = 'rgba(250,204,21,0.18)'; ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(250,204,21,0.4)'; ctx.stroke();
    ctx.textAlign = 'center'; ctx.fillStyle = '#FDE047';
    ctx.fillText(chipTxt, px + pw - 24 - chw / 2, hy + 1);

    // grid bendera: slot seragam 4:3, gambar di-fit, bingkai putih
    const gy = y + headH;
    d.allItems.forEach((it, i) => {
        const col = i % cols, row = Math.floor(i / cols);
        const sx = gx + col * (slotW + gap), sy = gy + row * (slotH + gapY);
        const img = imgs && imgs[i];
        let dw, dh;
        if (img && img.naturalWidth) {
            const sc = Math.min((slotW - 8) / img.naturalWidth, (slotH - 8) / img.naturalHeight);
            dw = img.naturalWidth * sc; dh = img.naturalHeight * sc;
        } else { dw = slotW - 8; dh = dw * 2 / 3; }
        const fx = sx + (slotW - dw) / 2, fy = sy + (slotH - dh) / 2;
        roundRect(ctx, fx - 4, fy - 4, dw + 8, dh + 8, 9);
        ctx.fillStyle = img ? '#ffffff' : 'rgba(255,255,255,0.14)'; ctx.fill();
        if (img) {
            ctx.save(); roundRect(ctx, fx, fy, dw, dh, 5); ctx.clip();
            try { ctx.drawImage(img, fx, fy, dw, dh); } catch (e) { /* gambar gagal digambar: bingkai putih tetap tampil */ }
            ctx.restore();
        }
        if (it.slip) {   // titik oranye = pernah diulang (sama dengan layar asli)
            ctx.beginPath(); ctx.arc(sx + slotW / 2, fy + dh + 6, 9, 0, Math.PI * 2);
            ctx.fillStyle = '#D97706'; ctx.fill();
            ctx.lineWidth = 3; ctx.strokeStyle = '#1B1433'; ctx.stroke();
        }
    });
    y += collH;

    // url
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `600 28px ${F}`; ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.fillText('flag-x-project.pages.dev', cx, (y + H - 36) / 2);   // di tengah sisa ruang antara panel dan frame
}

// ---------------------------------------------------------------- data kartu & teks share (tambah: lp, leveledTo, worldTotal)
function starterShareData() {
    const s = starterState;
    const sum = starterSummary();
    const res = s.result || {};
    const streak = parseInt(localStorage.getItem('flagx-streak') || 0);
    const lp = getLevelProgress(parseInt(localStorage.getItem('flagx-totalscore') || 0));
    const lv = lp.level;
    const lines = [
        starterResultTx('shareHead'),
        starterResultTx('shareLearned', { total: sum.total, first: sum.firstTry }),
        '⭐'.repeat(sum.stars) + '☆'.repeat(3 - sum.stars)
    ];
    if (res.first) lines.push(starterResultTx('shareXp', { xp: STARTER_XP_REWARD, lv }));
    if (streak > 0) lines.push(starterResultTx('shareStreak', { n: streak }));
    lines.push('', starterResultTx('shareCta'), 'flag-x-project.pages.dev');
    return {
        ...sum, lv, lp, streak,
        leveledTo: res.leveledTo || null,
        first: !!res.first,
        rounds: s.rounds,
        worldTotal: officialCountries.filter(hasFlagImage).length,
        text: lines.join('\n')
    };
}

// ============================================================================
// KARTU HASIL KUIS (pengganti generateShareCard lama: ring speedometer + card-template.png)
// Isi: medali bintang, pill "Flag-X · nama mode", judul, 3 koin bintang (dari akurasi) + pesan,
//      baris XP besar + level, lalu 4 tile 2x2 (Correct / Wrong / Accuracy / Avg. Time).
// ============================================================================
const RESULT_STAR_TIERS = [[90, 3], [70, 2], [0, 1]];   // [akurasi minimal, jumlah bintang]. Ubah ke [50, 1], [0, 0] kalau mau bisa 0 bintang.

function shareModeTitle(lastMode) {
    const t = translations[settings.language] || translations.en;
    if (lastMode === 'daily') return t.mode_daily_title || '';
    if (lastMode === 'bookmarks') return t.lib_bookmarks_title || '';
    const def = [...QUIZ_BASE_MODES, ...QUIZ_EXTRA_MODES].find(m => m.param === lastMode);
    return def ? (t['mode_' + def.id + '_title'] || '') : '';
}
function shareResultData() {
    let saved = null;
    try { const r = localStorage.getItem('lastQuizResult'); saved = r ? JSON.parse(r) : null; } catch (e) { saved = null; }
    saved = saved || {};
    const correct = saved.correct || 0, wrong = saved.wrong || 0;
    const accuracy = Number.isFinite(saved.accuracy) ? saved.accuracy : ((correct + wrong) > 0 ? Math.round(correct / (correct + wrong) * 100) : 0);
    const stars = (RESULT_STAR_TIERS.find(([min]) => accuracy >= min) || [0, 1])[1];
    const verdictKey = accuracy >= 90 ? 'profileMotivationExcellent' : accuracy >= 70 ? 'profileMotivationGreat' : accuracy >= 50 ? 'profileMotivationGood' : 'profileMotivationPractice';
    const mode = shareModeTitle(saved.lastMode);
    return {
        score: parseInt(saved.score) || 0,
        correct, wrong, accuracy, stars,
        avgTime: (saved.avgTime && saved.avgTime !== '-') ? saved.avgTime : '–',
        lp: getLevelProgress(parseInt(localStorage.getItem('flagx-totalscore') || 0)),
        kicker: mode ? `Flag-X · ${mode}` : 'Flag-X',
        title: shareTx('resultsTitle'),
        verdict: shareTx(verdictKey)
    };
}
function drawResultShareCard(canvas, d) {
    canvas.width = SHARE_W; canvas.height = SHARE_H;
    const ctx = canvas.getContext('2d');
    const W = SHARE_W, H = SHARE_H, cx = W / 2;
    const px = SHARE_PANEL_X, pw = SHARE_PANEL_W;

    const base = drawShareBase(ctx, { kicker: d.kicker, title: d.title, medalIcon: 'star' });
    // Bagian atas (bintang + baris XP/level) dibuat lebih besar, tile statistik lebih ramping.
    const SF = 1.2, RK = 1.4;
    let y = drawShareStars(ctx, cx, base.bottom + 16, d.stars, d.verdict, SF) + 18;

    const rowH = Math.round(148 * RK), tileH = 140, gap = 14;
    const panelH = rowH + 18 + tileH * 2 + gap + 20;
    shareGlass(ctx, px, y, pw, panelH);
    drawShareRewardRow(ctx, y, { xp: d.score, lp: d.lp, k: RK });
    shareDivider(ctx, y + rowH);
    shareTileGrid(ctx, y + rowH + 18, [
        { c: '#22C55E', v: String(d.correct), l: shareTx('resCorrect') },
        { c: '#EF4444', v: String(d.wrong), l: shareTx('resWrong') },
        { c: '#F59E0B', v: d.accuracy + '%', l: shareTx('resAccuracy') },
        { c: '#3B82F6', v: d.avgTime, l: shareTx('resAvgTime') }
    ], 2, tileH, gap);
    y += panelH;

    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `600 28px ${SHARE_FONT}`; ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.fillText('flag-x-project.pages.dev', cx, (y + H - 36) / 2);
}

// Pintu masuk lama: shareScore() -> generateShareCard(false) menggambar ke #share-canvas;
// generateShareCard(true) mengembalikan data URL (canvas terpisah).
async function generateShareCard(returnDataUrl = false) {
    let canvas = document.getElementById('share-canvas');
    if (returnDataUrl || !canvas) canvas = document.createElement('canvas');
    try {
        await Promise.all([
            document.fonts.ready,
            document.fonts.load('700 40px "Fredoka"').catch(() => {}),
            shareLoadIcons()
        ]);
        drawResultShareCard(canvas, shareResultData());
        return returnDataUrl ? canvas.toDataURL('image/png') : undefined;
    } catch (error) {
        console.error('Gagal menggambar Share Card:', error);
        return null;
    }
}
// ============================================================================
// FUNGSI TRIGGER TOMBOL (UI)
// ============================================================================
// Panggil ini saat Modal UI terbuka
function shareScore() {
    shareTextOverride = null;   // teks share kuis biasa (Starter Flags mengisinya sendiri)
    generateShareCard(false); // Render visualnya ke DOM <canvas>
    
    const modal = document.getElementById('share-card-modal');
    if (modal) { 
        modal.classList.add('active'); 
        document.body.classList.add('modal-open'); 
    }
}
function copyScoreToClipboard(text) {
    navigator.clipboard.writeText(text).then(() => { showToast(translations[settings.language].scoredCopied || 'Copied to clipboard!'); })
    .catch(() => {
        const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta);
        showToast(translations[settings.language].scoredCopied || 'Copied to clipboard!');
    });
}
function openHistoryFilterModal(type) {
    const isMode = type === 'mode';
    const modal = document.getElementById(isMode ? 'history-filter-modal' : 'history-sort-modal');
    const container = document.getElementById(isMode ? 'history-filter-options' : 'history-sort-options');
    
    const options = isMode ? historyFilterOptions : historySortOptions;
    const activeVal = isMode ? historyActiveFilter : historyActiveSort;
    const lang = settings.language;
    if (!modal || !container) return;
    container.innerHTML = options.map(opt => {
        const label = opt.labelKey ? (translations[lang][opt.labelKey] || opt.label || opt.value) : (opt.label || opt.value);
        const isActive = opt.value === activeVal;
        return `<button onclick="${isMode ? 'selectHistoryFilter' : 'selectHistorySort'}('${opt.value}')" class="w-full flex items-center gap-3 px-4 py-3 rounded-xl text-sm font-semibold transition-all duration-200 text-left ${isActive ? 'bg-[rgba(var(--primary-color-rgb),0.15)] text-[var(--primary-color)] border border-[rgba(var(--primary-color-rgb),0.3)]' : 'hover:bg-[var(--secondary-color)] text-[var(--text-color)]'}"><i class="fa-solid ${opt.icon} w-4 text-center ${isActive ? 'text-[var(--primary-color)]' : 'text-[var(--subtle-text-color)]'}"></i><span class="flex-1">${label}</span>${isActive ? '<i class="fa-solid fa-check text-[var(--primary-color)] text-xs ml-auto"></i>' : ''}</button>`;
    }).join('');
    modal.classList.add('active'); document.body.classList.add('modal-open');
}
function closeHistoryFilterModal() {
    closeSheet(document.getElementById('history-filter-modal'));
    closeSheet(document.getElementById('history-sort-modal'));
    closeSheet(document.getElementById('history-delete-modal'));
}
// --- HAPUS HISTORY BERDASARKAN PERIODE ---
const historyDeleteOptions = [
    { value: '24h', labelKey: 'delete24h', icon: 'fa-clock' },
    { value: '7d', labelKey: 'delete7d', icon: 'fa-calendar-week' },
    { value: '30d', labelKey: 'delete30d', icon: 'fa-calendar-days' },
    { value: 'all', labelKey: 'deleteAll', icon: 'fa-trash-can' }
];
let pendingDeletePeriod = null;
function openHistoryDeleteModal() {
    const modal = document.getElementById('history-delete-modal');
    const container = document.getElementById('history-delete-options');
    if (!modal || !container) return;
    const lang = settings.language;
    container.innerHTML = historyDeleteOptions.map(opt => {
        const label = translations[lang][opt.labelKey] || opt.value;
        const isDanger = opt.value === 'all';
        return `<button onclick="confirmHistoryDelete('${opt.value}')" class="w-full flex items-center gap-3 px-4 py-3 rounded-xl text-sm font-semibold transition-all duration-200 text-left hover:bg-[var(--secondary-color)] ${isDanger ? 'text-[var(--error-color)]' : 'text-[var(--text-color)]'}"><i class="fa-solid ${opt.icon} w-4 text-center ${isDanger ? 'text-[var(--error-color)]' : 'text-[var(--subtle-text-color)]'}"></i><span class="flex-1">${label}</span></button>`;
    }).join('');
    modal.classList.add('active'); document.body.classList.add('modal-open');
}
function confirmHistoryDelete(period) {
    closeHistoryFilterModal();
    pendingDeletePeriod = period;
    const lang = settings.language;
    const descKeyMap = { '24h': 'deleteConfirm24h', '7d': 'deleteConfirm7d', '30d': 'deleteConfirm30d', 'all': 'deleteConfirmAll' };
    const descEl = document.getElementById('delete-confirm-desc');
    if (descEl) descEl.textContent = translations[lang][descKeyMap[period]] || '';
    const modal = document.getElementById('history-delete-confirm-modal');
    if (modal) { modal.classList.add('active'); document.body.classList.add('modal-open'); }
}
function deleteHistoryByPeriod(period) {
    const KEY = 'flagx-quiz-history';
    let history = [];
    try { history = JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (e) { history = []; }
    if (period === 'all') {
        history = [];
    } else {
        const periodMs = { '24h': 24 * 60 * 60 * 1000, '7d': 7 * 24 * 60 * 60 * 1000, '30d': 30 * 24 * 60 * 60 * 1000 }[period] || 0;
        const cutoff = Date.now() - periodMs;
        history = history.filter(h => new Date(h.date).getTime() < cutoff);
    }
    localStorage.setItem(KEY, JSON.stringify(history));
    renderQuizHistory();
    showToast(translations[settings.language].historyDeleted || 'History deleted!');
}
function performHistoryDelete() {
    if (!pendingDeletePeriod) return;
    deleteHistoryByPeriod(pendingDeletePeriod);
    pendingDeletePeriod = null;
    document.getElementById('history-delete-confirm-modal')?.classList.remove('active');
    document.body.classList.remove('modal-open');
}
function selectHistoryFilter(value) {
    historyActiveFilter = value;
    const lang = settings.language;
    const opt = historyFilterOptions.find(o => o.value === value);
    const label = opt?.labelKey ? (translations[lang][opt.labelKey] || opt.label) : opt?.label;
    const labelEl = document.getElementById('history-filter-label');
    if (labelEl) labelEl.textContent = label || value;
    closeHistoryFilterModal(); 
    renderQuizHistory();
}
function selectHistorySort(value) {
    historyActiveSort = value;
    const lang = settings.language;
    const opt = historySortOptions.find(o => o.value === value);
    const label = opt?.labelKey ? (translations[lang][opt.labelKey] || opt.label) : opt?.label;
    const labelEl = document.getElementById('history-sort-label');
    if (labelEl) labelEl.textContent = label || value;
    closeHistoryFilterModal(); 
    renderQuizHistory();
}
// ============================================================================
// 15. AI GEMINI LOGIC (Fun Facts & Details)
// ============================================================================
async function getFunFact(itemName) {
    if (!itemName) return;
    const modalTitle = document.getElementById('gemini-modal-title');
    geminiModal.classList.add('active'); document.body.classList.add('modal-open');
    const currentLang = settings.language || 'en';
    geminiContentEl.innerHTML = `<div class="w-full flex flex-col items-center gap-2.5 py-2"><div class="skeleton-block h-4 w-full rounded"></div><div class="skeleton-block h-4 w-[85%] rounded"></div><div class="skeleton-block h-4 w-3/5 rounded"></div></div>`;
    if (modalTitle) modalTitle.textContent = `${(translations[currentLang] && translations[currentLang].funFact) ? translations[currentLang].funFact : "Fun Fact"}: ${itemName}`;
    const cacheKey = `funfact_${currentLang}_${itemName}`;
    const todayStr = new Date().toDateString(); 
    
    const cachedRaw = localStorage.getItem(cacheKey);
    if (cachedRaw) {
        try {
            const cachedData = JSON.parse(cachedRaw);
            if (cachedData.date === todayStr) { await new Promise(resolve => setTimeout(resolve, SKELETON_MIN_DELAY)); geminiContentEl.textContent = cachedData.fact; return; }
        } catch (e) { console.error("Cache parsing error:", e); }
    }
    try {
        const [response] = await Promise.all([
            fetch('/get-fun-facts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ countryName: itemName, language: currentLang }) }),
            new Promise(resolve => setTimeout(resolve, SKELETON_MIN_DELAY))
        ]);
        if (!response.ok) throw new Error('Server error');
        const data = await response.json();
        geminiContentEl.textContent = data.fact;
        localStorage.setItem(cacheKey, JSON.stringify({ date: todayStr, fact: data.fact }));
    } catch (error) {
        console.error("Fetch error:", error);
        geminiContentEl.innerHTML = '';
        const errorPara = document.createElement('p');
        errorPara.className = 'text-center py-4 text-sm font-medium'; errorPara.style.color = 'var(--error-color)';       
        errorPara.textContent = (translations[currentLang] && translations[currentLang].geminiError) ? translations[currentLang].geminiError : (currentLang === 'id' ? "Gagal memuat fakta. Silakan coba lagi." : "Connection error. Please try again.");
        geminiContentEl.appendChild(errorPara);
    }
}
async function getFlagDetail(itemName, flagUrl) {
    if (!itemName) return;
    const modal = document.getElementById('detail-modal');
    const titleEl = document.getElementById('detail-modal-title');
    const flagImgEl = document.getElementById('detail-flag-img');
    const flagPlaceholderEl = document.getElementById('detail-flag-placeholder');
    const loaderEl = document.getElementById('detail-loader');
    const dataContainer = document.getElementById('detail-data');
    const oldError = modal.querySelector('.error-message'); if (oldError) oldError.remove();
    titleEl.textContent = itemName;
    if (flagUrl) {
        flagImgEl.classList.remove('hidden'); flagImgEl.src = flagUrl;
        if (flagPlaceholderEl) { flagPlaceholderEl.classList.add('hidden'); flagPlaceholderEl.classList.remove('flex'); }
    } else {
        flagImgEl.classList.add('hidden');
        if (flagPlaceholderEl) { flagPlaceholderEl.classList.remove('hidden'); flagPlaceholderEl.classList.add('flex'); }
    }
    loaderEl.classList.remove('hidden'); dataContainer.classList.add('hidden');
    modal.classList.add('active'); document.body.classList.add('modal-open');
    const currentLang = settings.language || 'en';
    const cacheKey = `flag_detail_${currentLang}_${itemName}`;
    const todayStr = new Date().toDateString();
    const renderData = (data) => {
        loaderEl.classList.add('hidden'); dataContainer.classList.remove('hidden');
        document.getElementById('detail-capital').textContent = data.capital || '-'; document.getElementById('detail-established').textContent = data.established || '-';
        document.getElementById('detail-population').textContent = data.population || '-'; document.getElementById('detail-region').textContent = data.region || '-';
        document.getElementById('detail-language').textContent = data.language || '-'; document.getElementById('detail-vexillology').textContent = data.vexillology || translations[settings.language].detailNoInfo;
    };
    const cachedRaw = localStorage.getItem(cacheKey);
    if (cachedRaw) {
        try {
            const cachedData = JSON.parse(cachedRaw);
            if (cachedData.date === todayStr) { setTimeout(() => renderData(cachedData.data), SKELETON_MIN_DELAY); return; } 
            else if (!cachedData.date && typeof cachedData === 'object' && cachedData.capital) {
                setTimeout(() => renderData(cachedData), SKELETON_MIN_DELAY);
                localStorage.setItem(cacheKey, JSON.stringify({ date: todayStr, data: cachedData })); return;
            }
        } catch (e) { console.error("Cache parsing error:", e); }
    }
    try {
        const [response] = await Promise.all([
            fetch('/get-flag-details', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ countryName: itemName, language: currentLang }) }),
            new Promise(resolve => setTimeout(resolve, SKELETON_MIN_DELAY))
        ]);
        if (!response.ok) throw new Error('API Error');
        const result = await response.json();
        localStorage.setItem(cacheKey, JSON.stringify({ date: todayStr, data: result }));
        renderData(result);
    } catch (error) {
        console.error("Fetch detail error:", error);
        loaderEl.classList.add('hidden');
        const errorMsg = document.createElement('p'); errorMsg.className = 'error-message text-center py-4 text-sm font-medium'; errorMsg.style.color = 'var(--error-color)';        
        errorMsg.textContent = (translations[currentLang] && translations[currentLang].geminiError) ? translations[currentLang].geminiError : (currentLang === 'id' ? "Gagal memuat detail. Silakan coba lagi." : "Failed to load details. Please try again.");
        dataContainer.parentNode.insertBefore(errorMsg, dataContainer);
    }    
}
// ============================================================================
// 15B. FEEDBACK SYSTEM
// ============================================================================
let selectedFeedbackType = null;
const FEEDBACK_COOLDOWN_KEY = 'flagx-feedback-last-submit';
const FEEDBACK_COOLDOWN_MS = 60000;
function openFeedbackModal() {
    const modal = document.getElementById('feedback-modal');
    if (!modal) return;
    selectedFeedbackType = null;
    document.querySelectorAll('.feedback-type-card').forEach(c => c.classList.remove('active'));
    document.getElementById('feedback-entity-wrap')?.classList.add('hidden');
    const entityInput = document.getElementById('feedback-entity-input');
    if (entityInput) entityInput.value = '';
    const msgInput = document.getElementById('feedback-message-input');
    if (msgInput) msgInput.value = '';
    updateFeedbackCharCount();
    document.getElementById('feedback-error-msg')?.classList.add('hidden');
    modal.classList.add('active');
    document.body.classList.add('modal-open');
}
function closeFeedbackModal() {
    closeSheet(document.getElementById('feedback-modal'));
}
function selectFeedbackType(type) {
    selectedFeedbackType = type;
    document.querySelectorAll('.feedback-type-card').forEach(c => {
        c.classList.toggle('active', c.dataset.type === type);
    });
    const entityWrap = document.getElementById('feedback-entity-wrap');
    if (entityWrap) entityWrap.classList.toggle('hidden', !(type === 'flag' || type === 'correction'));
    document.getElementById('feedback-error-msg')?.classList.add('hidden');
}
function updateFeedbackCharCount() {
    const input = document.getElementById('feedback-message-input');
    const counter = document.getElementById('feedback-char-count');
    if (!input || !counter) return;
    const len = input.value.length;
    counter.textContent = `${len}/500`;
    counter.style.color = len >= 500 ? 'var(--error-color)' : 'var(--subtle-text-color)';
}
async function submitFeedback() {
    const lang = settings.language;
    const errorEl = document.getElementById('feedback-error-msg');
    const messageInput = document.getElementById('feedback-message-input');
    const message = messageInput ? messageInput.value.trim() : '';
    if (!selectedFeedbackType) {
        if (errorEl) { errorEl.textContent = translations[lang].feedbackErrorType || 'Please choose a category first.'; errorEl.classList.remove('hidden'); }
        return;
    }
    if (!message) {
        if (errorEl) { errorEl.textContent = translations[lang].feedbackErrorEmpty || 'Please write your message first.'; errorEl.classList.remove('hidden'); }
        messageInput?.classList.add('shake-input');
        setTimeout(() => messageInput?.classList.remove('shake-input'), 400);
        return;
    }
    if (errorEl) errorEl.classList.add('hidden');
    const lastSubmit = parseInt(localStorage.getItem(FEEDBACK_COOLDOWN_KEY) || '0');
    const now = Date.now();
    if (now - lastSubmit < FEEDBACK_COOLDOWN_MS) {
        showToast(translations[lang].feedbackCooldown || 'Please wait a moment before sending again.');
        return;
    }
    const submitBtn = document.getElementById('submit-feedback-btn');
    const originalHTML = submitBtn ? submitBtn.innerHTML : '';
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.classList.add('btn-loading');
        submitBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> <span>${translations[lang].feedbackSending || 'Sending...'}</span>`;
    }
    try {
        const entityInput = document.getElementById('feedback-entity-input');
        await addDoc(collection(db, "feedback"), {
            type: selectedFeedbackType,
            message: message,
            entityName: entityInput ? entityInput.value.trim() : '',
            userId: (auth && auth.currentUser) ? auth.currentUser.uid : null,
            username: (auth && auth.currentUser) ? auth.currentUser.displayName : null,
            screen: localStorage.getItem('lastActiveScreen') || 'unknown',
            appVersion: 'v.2.5',
            userAgent: navigator.userAgent,
            language: lang,
            status: 'new',
            createdAt: new Date()
        });
        localStorage.setItem(FEEDBACK_COOLDOWN_KEY, String(now));
        showToast(translations[lang].feedbackSuccess || '✅ Thank you! Feedback sent.');
        closeFeedbackModal();
    } catch (error) {
        console.error('Feedback submission error:', error);
        showToast(translations[lang].feedbackFailed || 'Failed to send. Please try again.');
    } finally {
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.classList.remove('btn-loading');
            submitBtn.innerHTML = originalHTML;
        }
    }
}
// ============================================================================
// 15C. STARTER FLAGS (pelajaran singkat untuk pemain baru)
// ----------------------------------------------------------------------------
// Alur : tawaran otomatis (sekali) -> 3 ronde x 4 bendera.
//   Tiap ronde: kartu flip "tebak dulu, baru buka" -> mini-kuis 2 opsi
//   (tanpa timer & nyawa; yang salah diulang di akhir ronde).
//   Selesai: +100 XP (sekali), badge Rookie, confetti, tombol Classic (Baru).
// Simpan: localStorage 'flagx-starter-offered' (tawaran pernah tampil)
//         localStorage 'flagx-starter-done'    (selesai; reward hanya sekali)
// Sengaja TIDAK menyentuh totalquizzes / history / streak: ini pelajaran, bukan kuis.
// UI = modal layar penuh (.modal), bukan .screen, jadi showScreen() & lastActiveScreen aman.
// ============================================================================
const STARTER_XP_REWARD = 100;
const STARTER_MAX_REASK = 2;   // satu bendera maks. diulang 2x setelah salah, lalu lanjut (anti loop)

// Konten = data murni. `name` HARUS sama persis dengan officialCountries.js.
// `vs` = pengecoh khusus (bendera mirip). Tanpa `vs` -> pengecoh acak dari ronde yang sama.
// `icon` = ikon Font Awesome ronde. `color` (terang) / `dark` (latar tombol, kontras ke teks putih) /
// `edge` (sisi 3D) / `rgb` = tema warna ronde; dipasang sebagai --sf-a / --sf-d / --sf-edge / --sf-rgb.
// Mau ronde/bendera lain (mis. Salib Nordik untuk paket lanjutan)? Cukup edit array ini.
const STARTER_ROUNDS = [
    {
        icon: 'fa-star', color: '#14B8A6', dark: '#0F766E', edge: '#134E4A', rgb: '20, 184, 166',
        title: { en: 'Iconic Flags', id: 'Bendera Ikonik' },
        intro: { en: 'Tap each card. Try to guess before you flip!', id: 'Ketuk tiap kartu. Coba tebak dulu sebelum dibuka!' },
        items: [
            { name: 'Japan', hook: { en: 'A red sun on pure white: the Land of the Rising Sun.', id: 'Matahari merah di atas putih bersih: Negeri Matahari Terbit.' } },
            { name: 'Canada', hook: { en: 'A red maple leaf between two red bars.', id: 'Daun maple merah di antara dua pita merah.' } },
            { name: 'Brazil', hook: { en: 'Green field, yellow diamond, blue globe with stars.', id: 'Latar hijau, belah ketupat kuning, bola biru berbintang.' } },
            { name: 'United States', hook: { en: '13 stripes and 50 stars: one star per state.', id: '13 garis dan 50 bintang: satu bintang per negara bagian.' } }
        ]
    },
    {
        icon: 'fa-grip-lines', color: '#3B82F6', dark: '#2563EB', edge: '#1E3A8A', rgb: '59, 130, 246',
        title: { en: 'Stripes & Crosses', id: 'Garis & Salib' },
        intro: { en: 'Remember the order of the colors.', id: 'Ingat urutan warnanya.' },
        items: [
            { name: 'France', hook: { en: 'Three vertical bars: blue, white, red.', id: 'Tiga pita tegak: biru, putih, merah.' } },
            { name: 'Italy', hook: { en: 'Like France, but green comes first.', id: 'Mirip Prancis, tapi diawali hijau.' } },
            { name: 'Germany', hook: { en: 'Three horizontal bands: black, red, gold.', id: 'Tiga pita datar: hitam, merah, emas.' } },
            { name: 'Switzerland', hook: { en: 'A white cross on red. One of only two square flags.', id: 'Salib putih di atas merah. Satu dari dua bendera persegi.' } }
        ]
    },
    {
        icon: 'fa-clone', color: '#D946EF', dark: '#A21CAF', edge: '#701A75', rgb: '217, 70, 239',
        title: { en: 'Look-alikes', id: 'Bendera Mirip' },
        intro: { en: 'These pairs fool almost everyone. Spot the difference!', id: 'Pasangan ini bikin banyak orang tertukar. Temukan bedanya!' },
        items: [
            { name: 'Indonesia', vs: 'Monaco', hook: { en: 'Red over white, a longer 3:2 shape. Monaco is squarer.', id: 'Merah di atas putih, bentuk 3:2 yang lebih panjang. Monaco lebih persegi.' } },
            { name: 'Monaco', vs: 'Indonesia', hook: { en: 'Also red over white, but squarer (5:4) than Indonesia.', id: 'Juga merah di atas putih, tapi lebih persegi (5:4) dari Indonesia.' } },
            { name: 'Australia', vs: 'New Zealand', hook: { en: 'Union Jack, a big 7-point star and the Southern Cross.', id: 'Union Jack, bintang besar bersudut 7, dan Rasi Salib Selatan.' } },
            { name: 'New Zealand', vs: 'Australia', hook: { en: 'Union Jack and 4 red stars with white edges. Not Australia!', id: 'Union Jack dan 4 bintang merah bertepi putih. Bukan Australia!' } }
        ]
    }
];
// Layar hadiah memakai warna primer app (ungu), bukan warna ronde
const STARTER_DONE_THEME = { color: '#7B47F5', dark: '#7B47F5', edge: '#4A2AA6', rgb: '123, 71, 245' };
// Warna keycap huruf A/B pada pilihan jawaban (sama dengan kuis utama)
const STARTER_KEYS = [
    { key: '#7B47F5', edge: '#4A2AA6' },
    { key: '#DB2777', edge: '#831843' }
];

let starterState = null;

const starterLang = () => (settings.language === 'id' ? 'id' : 'en');
function starterTx(key) {
    const t = translations[settings.language];
    return (t && t[key]) || translations.en[key] || '';
}
function starterFmt(key, vars = {}) {
    return Object.keys(vars).reduce((out, k) => out.split(`{${k}}`).join(vars[k]), starterTx(key));
}

// ---------------------------------------------------------------- tawaran otomatis
// Keluar di tengah percobaan pertama (setelah konfirmasi) = badge Rookie & XP hangus
const starterIsForfeited = () => localStorage.getItem('flagx-starter-forfeit') === '1'
    && localStorage.getItem('flagx-starter-done') !== '1';
function starterIsNewPlayer() {
    return parseInt(localStorage.getItem('flagx-totalquizzes') || 0) === 0
        && localStorage.getItem('flagx-starter-done') !== '1'
        && !starterIsForfeited();
}
// true = tunda dulu (loading, modal lain, sedang kuis, atau sync akun cloud belum selesai)
function starterOfferBlocked() {
    if (document.getElementById('app-loading-screen')) return true;
    if (document.querySelector('.modal.active, .bottom-sheet-overlay.active:not(.closing)')) return true;
    if (document.querySelector('#quiz-screen.active, #starter-screen.active, #starter-result-screen.active')) return true;
    const u = auth && auth.currentUser;
    // Login di perangkat baru: totalquizzes lokal masih 0 sampai syncScoreToCloud() selesai
    // (ia menulis flagx-last-uid). Tunggu sinyal itu supaya pemain lama tidak dikira baru.
    if (isRealUser(u) && localStorage.getItem('flagx-last-uid') !== u.uid) return true;
    return false;
}
function scheduleStarterOffer(delay = 1500, attempt = 0) {
    setTimeout(() => {
        if (!starterIsNewPlayer() || localStorage.getItem('flagx-starter-offered') === '1') return;
        if (starterOfferBlocked()) { if (attempt < 12) scheduleStarterOffer(1500, attempt + 1); return; }
        showStarterOffer();
    }, delay);
}
function showStarterOffer() {
    const modal = document.getElementById('starter-offer-modal');
    if (!modal) return;
    localStorage.setItem('flagx-starter-offered', '1');   // sekali saja, walau nanti ditutup
    modal.classList.add('active');
    document.body.classList.add('modal-open');
}
function closeStarterOffer() {
    document.getElementById('starter-offer-modal')?.classList.remove('active');
    syncModalOpen();
}
function refreshStarterHomeCard() {
    const card = document.getElementById('starter-home-card');
    card?.classList.toggle('is-done', localStorage.getItem('flagx-starter-done') === '1');
    card?.classList.toggle('is-forfeit', starterIsForfeited());
}

// ---------------------------------------------------------------- tema
// Warna aksen ronde dipasang ke screen Starter Flags; semua CSS Starter Flags membaca variabel ini.
function setStarterTheme(t, el = document.getElementById('starter-screen')) {
    if (!el) return;
    el.style.setProperty('--sf-a', t.color);
    el.style.setProperty('--sf-d', t.dark);
    el.style.setProperty('--sf-edge', t.edge);
    el.style.setProperty('--sf-rgb', t.rgb);
}

// ---------------------------------------------------------------- buka / tutup
// Starter Flags = 2 screen sendiri (lewat showScreen): #starter-screen (kartu belajar + kuis)
// dan #starter-result-screen (layar selamat, seluruh halaman scroll bersama).
let starterReturnScreen = 'home-screen';
function openStarterFlags() {
    if (!document.getElementById('starter-screen')) return;
    const rounds = STARTER_ROUNDS.map(r => ({
        ...r,
        items: r.items.map(it => {
            const f = officialByName.get(it.name);
            if (!f || !hasFlagImage(f)) { console.warn('[STARTER_ROUNDS] bendera tidak ditemukan:', it.name); return null; }
            return { ...it, flag: f.flag };
        }).filter(Boolean)
    })).filter(r => r.items.length >= 2);   // kuis 2 opsi butuh minimal 2 bendera
    if (!rounds.length) return;
    rounds.forEach(r => r.items.forEach(it => preloadFlagImage(it.flag)));   // hangatkan cache (SW cache-first)
    starterState = {
        rounds, r: 0, view: 'learn', seen: new Set(), queue: [], current: null,
        mastered: 0, total: 0, firstTry: 0, locked: false, timer: null, result: null,
        reward: localStorage.getItem('flagx-starter-done') !== '1' && !starterIsForfeited()   // selain itu: mode latihan
    };
    const cur = document.querySelector('.screen.active');
    starterReturnScreen = (cur && !STARTER_SCREEN_IDS.has(cur.id)) ? cur.id : 'home-screen';
    renderStarter();
    showScreen('starter-screen');
}
// `to` = screen tujuan; kosong = kembali ke screen asal (tempat Starter Flags dibuka)
function closeStarterFlags(to) {
    if (starterState) clearTimeout(starterState.timer);
    starterState = null;
    starterShareToken++;
    shareTextOverride = null;
    showScreen(to || starterReturnScreen || 'home-screen');
}

// ---------------------------------------------------------------- konfirmasi keluar (hanya saat reward masih bisa didapat)
function requestCloseStarter() {
    const s = starterState;
    const modal = document.getElementById('starter-quit-modal');
    if (!s || !s.reward || !modal) { closeStarterFlags(); return; }
    clearTimeout(s.timer);   // tahan auto-lanjut selama popup terbuka
    const set = (id, text) => { document.getElementById(id).textContent = text; };
    set('starter-quit-title', starterTx('starterQuitTitle'));
    set('starter-quit-desc', starterTx('starterQuitDesc'));
    set('starter-quit-badge', starterTx('starterQuitBadge'));
    set('starter-quit-xp', `+${STARTER_XP_REWARD} XP`);
    set('starter-quit-note', starterTx('starterQuitNote'));
    set('starter-quit-stay-btn', starterTx('starterQuitStay'));
    set('starter-quit-leave-btn', starterTx('starterQuitLeave'));
    modal.classList.add('active');
    document.body.classList.add('modal-open');
}
function stayInStarter() {
    closeSheet(document.getElementById('starter-quit-modal'));
    // jawaban benar sedang menunggu pindah soal -> jalankan lagi timernya
    if (starterState?.view === 'quiz' && document.querySelector('#starter-dock .sf-fb.is-good')) {
        starterState.timer = setTimeout(advanceStarterQuestion, 800);
    }
}
function leaveStarter() {
    localStorage.setItem('flagx-starter-forfeit', '1');
    closeSheet(document.getElementById('starter-quit-modal'));
    closeStarterFlags();
    refreshStarterHomeCard();
}

// ---------------------------------------------------------------- render: kerangka
// Hanya untuk screen pelajaran (belajar + kuis). Layar selamat punya renderer sendiri.
function renderStarter() {
    const s = starterState;
    const screen = document.getElementById('starter-screen');
    if (!s || !screen) return;
    if (s.view === 'done') { renderStarterResult(); return; }
    screen.dataset.view = s.view;
    setStarterTheme(s.rounds[s.r], screen);
    renderStarterTop();
    renderStarterHead();
    if (s.view === 'learn') renderStarterLearn();
    else renderStarterQuiz();
}

// Bar atas: 3 segmen ronde (emas = selesai) + chip hadiah. Semua ikon = Font Awesome.
function renderStarterTop() {
    const s = starterState;
    const segs = document.getElementById('starter-segs');
    if (segs) segs.innerHTML = s.rounds.map((_, i) => `<span class="sf-seg${i < s.r ? ' is-done' : (i === s.r ? ' is-current' : '')}"></span>`).join('');
    const chip = document.getElementById('starter-chip');
    if (!chip) return;
    if (s.reward) chip.innerHTML = `<i class="fa-solid fa-star"></i> +${STARTER_XP_REWARD}`;
    else chip.innerHTML = `<i class="fa-solid fa-rotate-right"></i> ${escapeHTML(starterTx('starterPractice'))}`;
    chip.classList.toggle('is-gold', !!s.reward);
}

// Head ronde: persisten (tidak ikut dirender ulang tiap soal) supaya bar bisa beranimasi mulus.
function renderStarterHead() {
    const s = starterState;
    const round = s.rounds[s.r];
    const lang = starterLang();
    const icon = document.querySelector('#starter-badge i');
    if (icon) icon.className = `fa-solid ${round.icon}`;
    const kicker = document.getElementById('starter-kicker');
    if (kicker) kicker.textContent = `${starterFmt('starterRoundLabel', { n: s.r + 1, total: s.rounds.length })} · ${starterTx(s.view === 'quiz' ? 'starterPhaseQuiz' : 'starterPhaseLearn')}`;
    const title = document.getElementById('starter-title');
    if (title) title.textContent = round.title[lang] || round.title.en;
    updateStarterProgress(false);
}
// Belajar: kartu terbuka / total. Kuis: bendera yang sudah dikuasai / total.
function updateStarterProgress(animate) {
    const s = starterState;
    if (!s || s.view === 'done') return;
    const quiz = s.view === 'quiz';
    const done = quiz ? s.mastered : s.seen.size;
    const total = quiz ? s.total : s.rounds[s.r].items.length;
    const pct = total ? Math.round(done / total * 100) : 0;
    const countEl = document.getElementById('starter-count');
    if (countEl) countEl.textContent = `${done}/${total}`;
    const bar = document.getElementById('starter-bar');
    if (!bar) return;
    bar.style.transition = animate ? '' : 'none';   // ganti fase = langsung, bukan "memundur"
    bar.style.width = `${pct}%`;
    if (!animate) { void bar.offsetWidth; bar.style.transition = ''; }
    bar.parentElement?.setAttribute('aria-valuenow', String(pct));
}

// ---------------------------------------------------------------- render: belajar
function renderStarterLearn() {
    const s = starterState;
    const lang = starterLang();
    const stage = document.getElementById('starter-stage');
    const dock = document.getElementById('starter-dock');
    if (!s || !stage || !dock) return;
    const round = s.rounds[s.r];
    const cards = round.items.map((it, i) => `
        <button type="button" class="sf-card" data-sf-card="${i}" style="--i:${i}" aria-pressed="false" aria-label="Flag ${i + 1}">
            <span class="sf-inner">
                <span class="sf-face sf-front">
                    <span class="sf-num">${i + 1}</span>
                    <img class="sf-flag" src="${escapeHTML(it.flag)}" alt="" draggable="false" onerror="this.style.visibility='hidden'">
                    <span class="sf-tap"><i class="fa-solid fa-hand-pointer"></i></span>
                </span>
                <span class="sf-face sf-back">
                    <img class="sf-thumb" src="${escapeHTML(it.flag)}" alt="" draggable="false">
                    <strong class="sf-name">${escapeHTML(it.name)}</strong>
                    <span class="sf-hook">${escapeHTML(it.hook[lang] || it.hook.en)}</span>
                    ${it.vs ? `<span class="sf-vs">≠ ${escapeHTML(it.vs)}</span>` : ''}
                </span>
            </span>
        </button>`).join('');
    stage.innerHTML = `
        <div class="sf-view">
            <p class="sf-hint"><i class="fa-solid fa-hand-pointer"></i><span>${escapeHTML(round.intro[lang] || round.intro.en)}</span></p>
            <div class="sf-grid">${cards}</div>
        </div>`;
    dock.innerHTML = `
        <div class="sf-dock-row">
            <div class="sf-pips" id="starter-pips" aria-hidden="true">${round.items.map(() => '<span class="sf-pip"></span>').join('')}</div>
            <button type="button" class="sf-btn sf-btn--accent" data-sf-act="quiz" disabled></button>
        </div>`;
    updateStarterLearnDock();
    stage.scrollTop = 0;
}

// Tombol terkunci (gembok + "Buka n lagi") sampai semua kartu dibuka, lalu jadi "Quiz me!"
function updateStarterLearnDock() {
    const s = starterState;
    if (!s || s.view !== 'learn') return;
    const left = s.rounds[s.r].items.length - s.seen.size;
    document.querySelectorAll('#starter-pips .sf-pip').forEach((p, i) => p.classList.toggle('is-on', s.seen.has(String(i))));
    const btn = document.querySelector('#starter-dock [data-sf-act="quiz"]');
    if (!btn) return;
    const wasLocked = btn.disabled;
    btn.disabled = left > 0;
    btn.innerHTML = left > 0
        ? `<span class="sf-btn-ic"><i class="fa-solid fa-lock"></i></span><span>${escapeHTML(starterFmt('starterRevealMore', { n: left }))}</span>`
        : `<span class="sf-btn-ic"><i class="fa-solid fa-play"></i></span><span>${escapeHTML(starterTx('starterQuizCta'))}</span>`;
    if (left <= 0 && wasLocked) { btn.classList.remove('sf-pop'); void btn.offsetWidth; btn.classList.add('sf-pop'); }
}

function flipStarterCard(card) {
    const s = starterState;
    if (!s || s.view !== 'learn') return;
    const flipped = card.classList.toggle('is-flipped');
    card.setAttribute('aria-pressed', String(flipped));
    if (flipped) s.seen.add(card.dataset.sfCard);
    updateStarterProgress(true);
    updateStarterLearnDock();
}

function startStarterQuiz() {
    const s = starterState;
    if (!s) return;
    const round = s.rounds[s.r];
    s.view = 'quiz';
    s.queue = fisherYates(round.items).map(it => ({ it, misses: 0 }));
    s.total = round.items.length;
    s.mastered = 0;
    renderStarter();
}

// ---------------------------------------------------------------- render: kuis
function renderStarterQuiz() {
    const s = starterState;
    const stage = document.getElementById('starter-stage');
    const dock = document.getElementById('starter-dock');
    if (!s || !stage || !dock) return;
    const q = s.queue[0];
    if (!q) { finishStarterRound(); return; }
    const round = s.rounds[s.r];
    const partner = q.it.vs && round.items.find(x => x.name === q.it.vs && x !== q.it);
    const pool = round.items.filter(x => x !== q.it);
    const wrong = partner || pool[Math.floor(Math.random() * pool.length)];
    s.current = { q, wrong };
    s.locked = false;
    const opts = fisherYates([q.it, wrong]);
    // Urutan sama dengan kuis utama: bendera -> pertanyaan besar -> pilihan bergaya keycap
    stage.innerHTML = `
        <div class="sf-view">
            <div class="sf-qwrap"><img class="sf-qimg" id="starter-qimg" src="${escapeHTML(q.it.flag)}" alt="Flag" draggable="false"></div>
            <p class="sf-prompt">${escapeHTML(starterTx('quizPromptFlag'))}</p>
            <div class="sf-opts">${opts.map((o, i) => `
                <button type="button" class="sf-opt" data-sf-opt="${escapeHTML(o.name)}" style="--key:${STARTER_KEYS[i].key};--key-edge:${STARTER_KEYS[i].edge}">
                    <span class="sf-key">${'AB'[i]}</span><span>${escapeHTML(o.name)}</span>
                </button>`).join('')}
            </div>
        </div>`;
    dock.innerHTML = '';
    stage.scrollTop = 0;
}

function answerStarter(btn) {
    const s = starterState;
    if (!s || s.locked || !s.current) return;
    s.locked = true;
    const q = s.current.q;
    const lang = starterLang();
    const stage = document.getElementById('starter-stage');
    const dock = document.getElementById('starter-dock');
    const img = document.getElementById('starter-qimg');
    const correct = btn.dataset.sfOpt === q.it.name;
    const name = escapeHTML(q.it.name);
    stage.querySelectorAll('.sf-opt').forEach(b => {
        b.disabled = true;
        if (b.dataset.sfOpt === q.it.name) b.classList.add('is-correct');
    });
    s.queue.shift();
    if (correct) {
        if (settings.soundEnabled !== false) sfxCorrect.play().catch(() => {});
        if ('vibrate' in navigator) navigator.vibrate([40, 20, 40]);
        if (q.misses === 0) s.firstTry++;
        s.mastered++;
        if (img) img.classList.add('is-correct');
        dock.innerHTML = `
            <div class="sf-fb is-good" role="status">
                <div class="sf-fb-main">
                    <span class="sf-fb-ic"><i class="fa-solid fa-check"></i></span>
                    <div class="sf-fb-text"><strong>${escapeHTML(starterTx('starterNice'))}</strong><span>${name}</span></div>
                </div>
            </div>`;
        s.timer = setTimeout(advanceStarterQuestion, 1100);
    } else {
        btn.classList.add('is-wrong');
        if (img) img.classList.add('is-wrong');
        if ('vibrate' in navigator) navigator.vibrate(100);
        q.misses++;
        q.it.slip = true;   // tandai bendera yang pernah salah (dipakai album di layar selesai)
        if (q.misses <= STARTER_MAX_REASK) s.queue.push(q);   // diulang di akhir ronde
        else s.mastered++;                                    // sudah 3x ditunjukkan jawabannya: lanjut, jangan loop
        dock.innerHTML = `
            <div class="sf-fb is-bad" role="status">
                <div class="sf-fb-main">
                    <span class="sf-fb-ic"><i class="fa-solid fa-xmark"></i></span>
                    <div class="sf-fb-text"><strong>${escapeHTML(starterTx('starterWrongTitle'))}</strong><span><b>${name}</b> · ${escapeHTML(q.it.hook[lang] || q.it.hook.en)}</span></div>
                </div>
                <button type="button" class="sf-btn sf-btn--light" data-sf-act="continue"><span>${escapeHTML(starterTx('starterGotIt'))}</span><i class="fa-solid fa-arrow-right"></i></button>
            </div>`;
    }
    updateStarterProgress(true);
}

function advanceStarterQuestion() {
    const s = starterState;
    if (!s || s.view !== 'quiz') return;
    clearTimeout(s.timer);
    if (!s.queue.length) finishStarterRound();
    else renderStarterQuiz();
}
function finishStarterRound() {
    const s = starterState;
    if (!s) return;
    if (s.r < s.rounds.length - 1) { s.r++; s.view = 'learn'; s.seen = new Set(); renderStarter(); }
    else finishStarter();
}

// ---------------------------------------------------------------- selesai: reward
function finishStarter() {
    const s = starterState;
    if (!s) return;
    const wasDone = localStorage.getItem('flagx-starter-done') === '1';
    const xpBefore = parseInt(localStorage.getItem('flagx-totalscore') || 0);
    let leveledTo = null;
    const earned = s.reward && !wasDone;
    if (earned) {
        localStorage.setItem('flagx-starter-done', '1');   // set DULU supaya tap ganda tidak bisa klaim 2x
        addToTotalScore(STARTER_XP_REWARD).catch(e => console.error('Starter XP sync error:', e));
        const from = calculateLevel(xpBefore), to = calculateLevel(xpBefore + STARTER_XP_REWARD);
        if (to > from) leveledTo = { from, to };
    }
    s.view = 'done';
    s.result = { first: earned, leveledTo, xpBefore, xpAfter: earned ? xpBefore + STARTER_XP_REWARD : xpBefore };
    renderStarterResult();
    showScreen('starter-result-screen');
    fireConfetti();
    refreshStarterHomeCard();
    try { evaluateAchievements({ silent: true }); } catch (e) { console.error(e); }
}

// ---------------------------------------------------------------- selesai: layar selamat (screen sendiri)
// Teks baru khusus layar ini (sengaja dipisah supaya objek `translations` tidak perlu diubah)
const STARTER_RESULT_TX = {
    en: {
        verdict3: 'Flawless start!',
        verdict2: 'Strong start!',
        verdict1: 'A good start!',
        retried: 'Retried',
        levelUpChip: 'LEVEL UP!',
        replayKicker: 'Practice run',
        replayTitle: 'Practice complete!',
        replayLabel: 'Practice mode',
        replaySub: 'XP already claimed',
        forfeitSub: 'Rewards no longer available',
        collectionTip: '{n} of {total} country flags',
        cardTitle: "I'm a Rookie!",
        cardKicker: 'Flag-X · Starter Flags',
        cardXp: 'XP earned',
        cardLevel: 'Level',
        shareHead: '🌱 I just became a Flag-X Rookie!',
        shareLearned: '🚩 {total} flags learned · ✅ {first}/{total} on the first try',
        shareXp: '🏅 +{xp} XP · Lv. {lv}',
        shareStreak: '🔥 {n}-day streak',
        shareCta: 'Think you can beat me? 👇'
    },
    id: {
        verdict3: 'Awal yang mulus!',
        verdict2: 'Awal yang kuat!',
        verdict1: 'Awal yang bagus!',
        retried: 'Diulang',
        levelUpChip: 'LEVEL NAIK!',
        replayKicker: 'Latihan ulang',
        replayTitle: 'Latihan selesai!',
        replayLabel: 'Mode latihan',
        replaySub: 'XP sudah diklaim',
        forfeitSub: 'Hadiah sudah hangus',
        collectionTip: '{n} dari {total} bendera negara',
        cardTitle: 'Aku Rookie!',
        cardKicker: 'Flag-X · Starter Flags',
        cardXp: 'XP didapat',
        cardLevel: 'Level',
        shareHead: '🌱 Aku baru saja jadi Rookie di Flag-X!',
        shareLearned: '🚩 {total} bendera dipelajari · ✅ {first}/{total} benar di percobaan pertama',
        shareXp: '🏅 +{xp} XP · Lv. {lv}',
        shareStreak: '🔥 Streak {n} hari',
        shareCta: 'Berani adu skor denganku? 👇'
    }
};
function starterResultTx(key, vars = {}) {
    const pack = STARTER_RESULT_TX[starterLang()] || STARTER_RESULT_TX.en;
    const raw = (pack[key] !== undefined ? pack[key] : STARTER_RESULT_TX.en[key]) || '';
    return Object.keys(vars).reduce((out, k) => out.split(`{${k}}`).join(vars[k]), raw);
}

// Ringkasan hasil: dipakai layar selamat DAN kartu share
function starterSummary() {
    const s = starterState;
    const allItems = s.rounds.flatMap(r => r.items);
    const total = allItems.length;
    const firstTry = s.firstTry;
    const ratio = total ? firstTry / total : 1;
    const stars = ratio >= 0.9 ? 3 : (ratio >= 0.6 ? 2 : 1);   // minimal 1 bintang: ini pelajaran, bukan ujian
    const retried = allItems.filter(it => it.slip).length;
    return { allItems, total, firstTry, stars, retried, marks: retried === total - firstTry };   // marks = data "pernah salah" lengkap
}

// ---------------------------------------------------------------- share
// Alur sama dengan Share Score di layar hasil kuis: kartu gambar (canvas) di sheet #share-card-modal
// + teks panjang saat tombol Share ditekan. Teksnya lewat `shareTextOverride` (dibaca listener #share-card-btn).
let shareTextOverride = null;
let starterShareToken = 0;

function shareStarterResult(text) {   // cadangan bila sheet share tidak ada
    if (navigator.share) {
        navigator.share({ title: 'Flag-X', text }).catch(err => {
            if (!err || err.name !== 'AbortError') copyScoreToClipboard(text);
        });
    } else {
        copyScoreToClipboard(text);
    }
}
// Gambar bendera untuk canvas harus CORS-clean. Query kecil dipakai supaya tidak bentrok dengan entri
// cache SW (cache-first) yang bisa berupa respons opaque dari <img> biasa. Gagal muat = dilewati (kartu tetap jadi).
function loadShareImage(url) {
    return new Promise(resolve => {
        const img = new Image();
        const timer = setTimeout(() => resolve(null), 7000);
        img.crossOrigin = 'anonymous';
        img.onload = () => { clearTimeout(timer); resolve(img); };
        img.onerror = () => { clearTimeout(timer); resolve(null); };
        try { const u = new URL(url, location.href); u.searchParams.set('fx', '1'); img.src = u.href; }
        catch (e) { img.src = url; }
    });
}

function openStarterShare() {
    const s = starterState;
    if (!s || !s.result) return;
    const d = starterShareData();
    const canvas = document.getElementById('share-canvas');
    const modal = document.getElementById('share-card-modal');
    if (!canvas || !modal) { shareStarterResult(d.text); return; }
    shareTextOverride = d.text;
    const token = ++starterShareToken;
    drawStarterShareCard(canvas, d, []);   // langsung tampil tanpa bendera, lalu digambar ulang begitu gambar & font siap
    modal.classList.add('active');
    document.body.classList.add('modal-open');
    const fonts = (document.fonts && document.fonts.load) ? Promise.all([document.fonts.load('700 40px "Fredoka"').catch(() => {}), shareLoadIcons()]) : Promise.resolve();
    Promise.all([fonts, ...d.allItems.map(it => loadShareImage(it.flag))]).then(res => {
        if (token !== starterShareToken || !modal.classList.contains('active')) return;
        drawStarterShareCard(canvas, d, res.slice(1));
    });
}

function renderStarterResult() {
    const s = starterState;
    const screen = document.getElementById('starter-result-screen');
    const page = document.getElementById('starter-result-page');
    if (!s || !screen || !page) return;
    const lang = starterLang();
    const res = s.result || { first: false, leveledTo: null, xpBefore: 0, xpAfter: 0 };
    const { total, firstTry, stars, retried } = starterSummary();
    const worldTotal = officialCountries.filter(hasFlagImage).length;
    const lpBefore = getLevelProgress(res.xpBefore);
    const lpAfter = getLevelProgress(res.xpAfter);
    const rookie = (typeof ACHIEVEMENTS !== 'undefined') ? ACHIEVEMENTS.find(a => a.id === 'rookie') : null;
    const medalLabel = rookie ? (rookie.name[lang] || rookie.name.en) : 'Rookie';
    const shareLabel = (translations[settings.language] && translations[settings.language].shareBtn) || 'Share';
    const lvlText = lpAfter.level >= 50
        ? translations[settings.language].maxLevelReached
        : `${lpAfter.currentXPInLevel.toLocaleString()} / ${lpAfter.nextLevelXPThreshold.toLocaleString()} XP`;
    const startPct = res.leveledTo ? 0 : lpBefore.percentage;   // bar mulai dari kosong bila naik level
    setStarterTheme(STARTER_DONE_THEME, screen);

    // ---- teks yang beda antara pertama kali vs latihan ulang ----
    const kickerIcon = res.first ? 'fa-award' : 'fa-rotate-right';
    const kickerText = res.first ? starterTx('starterBadgeNote') : starterResultTx('replayKicker');
    const titleText = res.first ? starterTx('starterDoneTitle') : starterResultTx('replayTitle');

    // ---- bintang (koin emas) ----
    const starsHTML = [0, 1, 2].map(i =>
        `<span class="sfr-star${i < stars ? ' is-on' : ''}" style="--i:${i}"><i class="fa-solid fa-star"></i></span>`
    ).join('');

    // ---- baris atas panel: XP + level (pertama kali) / mode latihan (ulang) ----
    let rowHTML;
    if (res.first) {
        const rightHTML = res.leveledTo
            ? `<span class="sfr-lvup">${escapeHTML(starterResultTx('levelUpChip'))}</span>
               <b class="sfr-lvft">Lv. ${res.leveledTo.from} → Lv. ${res.leveledTo.to}</b>`
            : `<div class="sfr-lvl"><span class="sfr-lvl-badge">Lv. ${lpAfter.level}</span><span class="sfr-lvl-txt">${escapeHTML(lvlText)}</span></div>
               <div class="sfr-lvl-bar"><span id="starter-lvl-bar" style="width:${startPct}%"></span></div>`;
        rowHTML = `
            <div class="sfr-rw-l">
                <p class="sfr-rw-label">${escapeHTML(starterTx('resultsFinalScore'))}</p>
                <span class="sfr-xp">+<span id="starter-xp-num">0</span><small>XP</small></span>
            </div>
            <div class="sfr-rw-r">${rightHTML}</div>`;
    } else {
        rowHTML = `
            <div class="sfr-ghost">
                <span class="sfr-ghost-ic"><i class="fa-solid fa-rotate-right"></i></span>
                <div>
                    <strong>${escapeHTML(starterResultTx('replayLabel'))}</strong>
                    <span class="sfr-ghost-sub">${escapeHTML(starterResultTx(starterIsForfeited() ? 'forfeitSub' : 'replaySub'))}</span>
                </div>
            </div>
            <span class="sfr-xp sfr-xp--off">+0<small>XP</small></span>`;
    }

    // ---- 3 tile: bendera · sekali coba · diulang (atau jumlah ronde bila tidak ada yang diulang) ----
    const tileList = [
        { c: '#8B6CF7', val: total, label: starterTx('starterStatFlags') },
        { c: '#22C55E', val: `${firstTry}/${total}`, label: starterTx('starterStatFirst') },
        retried > 0
            ? { c: '#F59E0B', val: retried, label: starterResultTx('retried') }
            : { c: '#3B82F6', val: `${s.rounds.length}/${s.rounds.length}`, label: starterTx('starterStatRounds') }
    ];
    const tilesHTML = tileList.map((t, i) => `
        <div class="sfr-tile" style="--c:${t.c};--i:${i}">
            <b>${escapeHTML(String(t.val))}</b>
            <small>${escapeHTML(t.label)}</small>
        </div>`).join('');

    // ---- album: 1 grid; warna ronde = bayangan bendera; titik oranye = pernah diulang ----
    let k = 0;
    const flagsHTML = s.rounds.map(r => r.items.map(it => {
        const idx = k++;
        return `<span class="sfr-flag" style="--k:${idx};--c:${r.color}" title="${escapeHTML(it.name)}">`
            + `<img src="${escapeHTML(it.flag)}" alt="${escapeHTML(it.name)}" draggable="false" onerror="this.style.visibility='hidden'">`
            + (it.slip ? '<span class="sfr-mark"></span>' : '')
            + `</span>`;
    }).join('')).join('');

    page.innerHTML = `
        <div class="sf-top">
            <button type="button" class="sf-close" data-sf-act="close" aria-label="Close"><i class="fa-solid fa-xmark"></i></button>
            <div class="sf-segs" aria-hidden="true">${s.rounds.map(() => '<span class="sf-seg is-done"></span>').join('')}</div>
            <button type="button" class="sf-close" data-sf-act="share" aria-label="${escapeHTML(shareLabel)}"><i class="fa-solid fa-share-nodes"></i></button>
        </div>
        <div class="sfr">
            <span class="sfr-spark sfr-sp1" aria-hidden="true"></span>
            <span class="sfr-spark sfr-sp2" aria-hidden="true"></span>
            <span class="sfr-spark sfr-sp3" aria-hidden="true"></span>
            <span class="sfr-spark sfr-sp4" aria-hidden="true"></span>
            <button type="button" class="sfr-medal" data-sfr-cheer aria-label="${escapeHTML(medalLabel)}">
                <span class="sfr-tail sfr-tail-l"></span><span class="sfr-tail sfr-tail-r"></span>
                <span class="sfr-seal"><span class="sfr-coin"><i class="fa-solid fa-seedling"></i></span></span>
            </button>
            <span class="sfr-kicker"><i class="fa-solid ${kickerIcon}"></i>${escapeHTML(kickerText)}</span>
            <h2 class="sfr-title">${escapeHTML(titleText)}</h2>
            <div class="sfr-stars" role="img" aria-label="${stars}/3">${starsHTML}</div>
            <p class="sfr-verdict">${escapeHTML(starterResultTx('verdict' + stars))}</p>
            <div class="sfr-panel">
                <div class="sfr-rw">${rowHTML}</div>
                <div class="sfr-tiles">${tilesHTML}</div>
            </div>
            <div class="sfr-coll">
                <div class="quiz-section-label">
                    <span class="quiz-section-badge"><i class="fa-solid fa-flag"></i></span>
                    <span>${escapeHTML(starterTx('starterCollection'))}</span>
                    <span class="sfr-count" title="${escapeHTML(starterResultTx('collectionTip', { n: total, total: worldTotal }))}"><i class="fa-solid fa-earth-americas"></i>${total}/${worldTotal}</span>
                </div>
                <div class="sfr-grid">${flagsHTML}</div>
            </div>
            <button type="button" class="sf-btn sf-btn--gold sfr-cta" data-sf-act="classic">
                <span class="sf-btn-ic"><i class="fa-solid fa-play"></i></span>
                <span>${escapeHTML(starterTx('starterPlayClassic'))}</span>
            </button>
        </div>`;
    const scroller = document.getElementById('starter-result-scroll');
    if (scroller) scroller.scrollTop = 0;

    // kejutan kecil: ketuk medali -> koin berputar + konfeti lagi
    const medal = page.querySelector('[data-sfr-cheer]');
    if (medal) medal.addEventListener('click', () => {
        if (medal.classList.contains('is-cheer')) return;
        medal.classList.add('is-cheer');
        fireConfetti();
        if ('vibrate' in navigator) navigator.vibrate([30, 40, 30]);
        setTimeout(() => medal.classList.remove('is-cheer'), 800);
    });
    // getar halus saat medali mendarat
    setTimeout(() => {
        if (starterState && starterState.view === 'done' && 'vibrate' in navigator) navigator.vibrate([35, 45, 35, 45, 90]);
    }, 520);
    // hitung naik XP (+ isi bar level bila tidak naik level) setelah panel hadiah muncul
    if (res.first) {
        setTimeout(() => {
            if (!starterState || starterState.view !== 'done') return;
            const num = document.getElementById('starter-xp-num');
            if (num) animateCounter(num, STARTER_XP_REWARD, 1000);
            const bar = document.getElementById('starter-lvl-bar');
            if (bar) bar.style.width = `${lpAfter.percentage}%`;
        }, 1150);
    }
}

// ---------------------------------------------------------------- event
function handleStarterClick(e) {
    if (!starterState) return;
    const card = e.target.closest('[data-sf-card]');
    if (card) { flipStarterCard(card); return; }
    const opt = e.target.closest('[data-sf-opt]');
    if (opt) { answerStarter(opt); return; }
    const act = e.target.closest('[data-sf-act]');
    if (!act || act.disabled) return;
    switch (act.dataset.sfAct) {
        case 'quiz': startStarterQuiz(); break;
        case 'continue': advanceStarterQuestion(); break;
        case 'close': requestCloseStarter(); break;
        case 'share': openStarterShare(); break;
        case 'classic':
            closeStarterFlags('quiz-modes-screen');
            requestStartQuiz('classic', null, { reverse: false });   // buka sheet setup: pemain baru sudah default Baru + Easy
            break;
        case 'home':
            closeStarterFlags('home-screen');
            break;
    }
}
function initStarterFlags() {
    const on = (id, fn) => document.getElementById(id)?.addEventListener('click', fn);
    on('starter-home-card', () => openStarterFlags());
    on('starter-close-btn', requestCloseStarter);
    on('starter-quit-stay-btn', stayInStarter);
    on('starter-quit-leave-btn', leaveStarter);
    on('starter-offer-start-btn', () => { closeStarterOffer(); openStarterFlags(); });
    on('starter-offer-skip-btn', () => { closeStarterOffer(); showToast(starterTx('starterSkipToast')); });
    ['starter-screen', 'starter-result-screen'].forEach(id => document.getElementById(id)?.addEventListener('click', handleStarterClick));
    refreshStarterHomeCard();
    // Pemain yang sudah lewat onboarding (mis. setelah update app) ditawari di sini;
    // pemain yang baru onboarding ditawari lewat closeOnboarding().
    if (localStorage.getItem('flagx-onboarded')) scheduleStarterOffer(2500);
}
// ============================================================================
// 16. ONBOARDING
// ============================================================================
function initOnboarding() {
    if (localStorage.getItem('flagx-onboarded')) return;
    const modal = document.getElementById('onboarding-modal');
    if (!modal) return;
    modal.classList.add('active'); document.body.classList.add('modal-open');
    let currentSlide = 0; const slides = modal.querySelectorAll('.onboard-slide'); const dots = modal.querySelectorAll('.onboard-dot');
    
    function showSlide(n) {
        slides.forEach((s, i) => s.classList.toggle('active-slide', i === n));
        dots.forEach((d, i) => d.classList.toggle('active-dot', i === n));
        currentSlide = n;
        const nextBtn = document.getElementById('onboard-next-btn');
        if (nextBtn) nextBtn.textContent = n === slides.length - 1 ? (translations[settings.language].letsGoBtn || "Let's Go!") : (translations[settings.language].nextBtn || 'Next');
    }
    showSlide(0);
    const nextBtn = document.getElementById('onboard-next-btn');
    const skipBtn = document.getElementById('onboard-skip-btn');
    if (nextBtn) nextBtn.onclick = () => { if (currentSlide < slides.length - 1) showSlide(currentSlide + 1); else closeOnboarding(); };
    if (skipBtn) skipBtn.onclick = closeOnboarding;
}
function closeOnboarding() {
    const modal = document.getElementById('onboarding-modal');
    if (modal) closeSheet(modal);
    localStorage.setItem('flagx-onboarded', '1');
    scheduleStarterOffer(1500);
}
// ============================================================================
// 17. CENTRALIZED EVENT LISTENERS
// ============================================================================
function setupEventListeners() {
    // Top Bar & Menus
    document.getElementById('notification-bell-btn')?.addEventListener('click', handleNotificationBellClick);
    document.getElementById('login-google-btn')?.addEventListener('click', handleLogin);
    document.getElementById('logout-btn')?.addEventListener('click', () => {
        const lang = settings.language;
        openConfirmActionModal({
            icon: 'fa-right-from-bracket',
            title: translations[lang].confirmLogoutTitle,
            desc: translations[lang].confirmLogoutDesc,
            confirmLabel: translations[lang].confirmLogoutBtn,
            onConfirm: handleLogout
        });
    });
        document.getElementById('delete-account-btn')?.addEventListener('click', () => {
        const lang = settings.language;
        openConfirmActionModal({
            icon: 'fa-trash-can',
            title: translations[lang].deleteAccountTitle,
            desc: translations[lang].deleteAccountDesc,
            confirmLabel: translations[lang].deleteAccountConfirmBtn,
            onConfirm: handleDeleteAccount
        });
    });
    document.getElementById('confirm-action-yes-btn')?.addEventListener('click', () => {
        const cb = _confirmActionCallback;
        closeSheet(document.getElementById('confirm-action-modal'));
        _confirmActionCallback = null;
        if (typeof cb === 'function') cb();
    });
    document.getElementById('confirm-action-cancel-btn')?.addEventListener('click', () => {
        closeSheet(document.getElementById('confirm-action-modal'));
        _confirmActionCallback = null;
    });
    // Desktop Sidebar & Header (profile chip lives in the header and reuses the existing
    // hamburger drawer/profile-panel, restyled as an anchored dropdown at desktop breakpoint;
    // Settings is a centered modal — settings-panel itself is relocated into it via
    // relocateSettingsPanel())
    document.getElementById('desktop-header-notif-btn')?.addEventListener('click', handleNotificationBellClick);
    document.getElementById('desktop-header-profile-chip')?.addEventListener('click', () => { document.getElementById('profile-btn')?.click(); });
    document.getElementById('desktop-header-settings-btn')?.addEventListener('click', () => { const m = document.getElementById('desktop-settings-modal'); if (m) { m.classList.add('active'); document.body.classList.add('modal-open'); } });
    document.getElementById('close-desktop-settings-btn')?.addEventListener('click', () => { document.getElementById('desktop-settings-modal')?.classList.remove('active'); document.body.classList.remove('modal-open'); });
    document.getElementById('desktop-sidebar-collapse-btn')?.addEventListener('click', toggleDesktopSidebarCollapse);
    
    // Panels & Modals Open/Close
    // sesudah
if (profileBtn) profileBtn.addEventListener('click', (e) => { 
    e.stopPropagation(); 
    const drawer = document.getElementById('hamburger-drawer');
    if (drawer.classList.contains('active')) { closeSheet(drawer); return; }
    closeAllPanels();
    
    const xp = parseInt(localStorage.getItem('flagx-totalscore') || 0);
    const streak = parseInt(localStorage.getItem('flagx-streak') || 0);
    const lang = settings.language;
    const storedBestStreak = parseInt(localStorage.getItem('flagx-beststreak') || 0);
    const bestStreak = Math.max(streak, storedBestStreak);
    if (bestStreak !== storedBestStreak) localStorage.setItem('flagx-beststreak', bestStreak);
    const bestStreakStat = document.getElementById('profile-best-streak-stat');
    const bestStreakIcon = document.getElementById('profile-beststreak-icon');
    if (bestStreakStat) {
        bestStreakStat.textContent = bestStreak;
        if (bestStreak < 1) {
            bestStreakStat.className = "font-black text-lg leading-none text-gray-400";
            if (bestStreakIcon) bestStreakIcon.className = "fa-solid fa-fire text-gray-400 text-sm";
        } else {
            bestStreakStat.className = "font-black text-lg leading-none bg-clip-text text-transparent bg-gradient-to-r from-orange-500 to-amber-500";
            if (bestStreakIcon) bestStreakIcon.className = "fa-solid fa-fire text-orange-500 text-sm";
        }
    }
    const totalQuizzesStat = document.getElementById('profile-total-quizzes-stat');
    const accuracyStat = document.getElementById('profile-accuracy-stat');
    const lifetimeCorrect = parseInt(localStorage.getItem('flagx-lifetimecorrect') || 0);
    const lifetimeAttempted = parseInt(localStorage.getItem('flagx-lifetimeattempted') || 0);
    const accuracyPct = lifetimeAttempted > 0 ? Math.round((lifetimeCorrect / lifetimeAttempted) * 100) : 0;
    if (totalQuizzesStat) totalQuizzesStat.textContent = parseInt(localStorage.getItem('flagx-totalquizzes') || 0).toLocaleString();
    if (accuracyStat) accuracyStat.textContent = lifetimeAttempted > 0 ? accuracyPct + '%' : '–';
    const memberSinceEl = document.getElementById('profile-member-since');
    if (memberSinceEl) memberSinceEl.textContent = (isRealUser(auth.currentUser) && auth.currentUser.metadata) ? formatMemberSince(auth.currentUser.metadata.creationTime, lang) : '';
    const rankStat = document.getElementById('profile-rank-stat');
    if (rankStat) {
        rankStat.textContent = '…';
        if (isRealUser(auth.currentUser)) {
            const myToken = ++_rankFetchToken;
            fetchUserRank(xp).then(rank => {
                if (myToken !== _rankFetchToken) return;
                if (rankStat) rankStat.textContent = rank ? `#${rank}` : '–';
            });
        } else {
            rankStat.textContent = '–';
        }
    }
    renderAchievementSheet();
    renderAchievementPreviewRow();
    drawer.classList.add('active');
    document.body.classList.add('modal-open');
});
    if (infoBtn) infoBtn.addEventListener('click', (e) => { e.stopPropagation(); closeAllPanels(); disclaimerPanel.classList.add('active'); document.body.classList.add('modal-open'); });
    document.getElementById('open-leaderboard-btn')?.addEventListener('click', () => { showScreen('leaderboard-screen'); loadLeaderboard(); });
    
    // Quiz Flow
    document.getElementById('end-quiz-btn')?.addEventListener('click', () => { endQuizModal.classList.add('active'); document.body.classList.add('modal-open'); });
    document.getElementById('cancel-end-quiz-btn')?.addEventListener('click', () => { closeSheet(endQuizModal); });
    document.getElementById('confirm-end-quiz-btn')?.addEventListener('click', () => { closeSheet(endQuizModal); endQuiz(); });
    
    // Standard Modal Close Buttons
    document.getElementById('close-gemini-modal-btn')?.addEventListener('click', () => { closeSheet(geminiModal); });
    document.getElementById('close-gemini-modal-x-btn')?.addEventListener('click', () => { closeSheet(geminiModal); });
    document.getElementById('close-detail-modal-btn')?.addEventListener('click', () => { closeSheet(document.getElementById('detail-modal')); });
    ['open-achievement-sheet-btn', 'guest-achievement-btn'].forEach(id => {
        document.getElementById(id)?.addEventListener('click', (e) => { e.stopPropagation(); renderAchievementSheet(); document.getElementById('achievement-sheet').classList.add('active'); document.body.classList.add('modal-open'); });
    });
    document.getElementById('achievement-login-btn')?.addEventListener('click', (e) => { closeSheet(document.getElementById('achievement-sheet')); handleLogin(e); });
    document.getElementById('close-achievement-sheet-btn')?.addEventListener('click', () => { closeSheet(document.getElementById('achievement-sheet')); });
    document.getElementById('toggle-missed-btn')?.addEventListener('click', () => { document.getElementById('missed-flags-modal')?.classList.add('active'); document.body.classList.add('modal-open'); });
    document.getElementById('close-missed-flags-modal-btn')?.addEventListener('click', () => { closeSheet(document.getElementById('missed-flags-modal')); });
    document.getElementById('close-detail-modal-x-btn')?.addEventListener('click', () => { closeSheet(document.getElementById('detail-modal')); });
    document.getElementById('close-share-card-x-btn')?.addEventListener('click', () => { closeSheet(document.getElementById('share-card-modal')); });
    document.getElementById('close-hamburger-drawer-btn')?.addEventListener('click', () => closeSheet(document.getElementById('hamburger-drawer')));
    document.getElementById('close-level-info-btn')?.addEventListener('click', () => closeSheet(document.getElementById('level-info-panel')));
    document.getElementById('close-library-sheet-btn')?.addEventListener('click', () => { closeLibraryQuickSheet(); });
    document.getElementById('close-quiz-variant-sheet-btn')?.addEventListener('click', () => closeSheet(document.getElementById('quiz-variant-sheet')));
    document.querySelectorAll('.bottom-sheet-overlay').forEach(overlay => {
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeSheet(overlay);
    });
});
// Un-hover card library kalau tap di luar card & di luar sheet/modal terkait
document.addEventListener('click', (e) => {
    if (!activeLibCard) return;
    if (activeLibCard.contains(e.target)) return;
    if (e.target.closest('#library-quick-sheet, #detail-modal, #gemini-modal')) return;
    activeLibCard.classList.remove('card-active');
    activeLibCard = null;
});
    document.getElementById('close-level-up-btn')?.addEventListener('click', () => { closeSheet(document.getElementById('level-up-modal')); });
    document.getElementById('close-achievement-unlock-btn')?.addEventListener('click', () => {
        closeSheet(document.getElementById('achievement-unlock-modal'));
        if (achvQueue.length) pumpAchievementModal(450);   // badge berikutnya, setelah animasi tutup selesai
    });
    document.getElementById('close-streak-milestone-btn')?.addEventListener('click', () => { closeSheet(document.getElementById('streak-milestone-modal')); });
    document.getElementById('close-share-card-btn')?.addEventListener('click', () => { closeSheet(document.getElementById('share-card-modal')); });
    document.getElementById('close-disclaimer-x-btn')?.addEventListener('click', () => { closeSheet(disclaimerPanel); });
    document.getElementById('close-unofficial-info-btn')?.addEventListener('click', closeUnofficialInfoModal);
    document.getElementById('close-library-note-btn')?.addEventListener('click', closeLibraryNoteModal);
    document.getElementById('close-overlay-blocked-btn')?.addEventListener('click', () => {
        document.getElementById('notif-overlay-blocked-modal')?.classList.remove('active');
        document.body.classList.remove('modal-open');
    });
    document.getElementById('confirm-delete-history-btn')?.addEventListener('click', performHistoryDelete);
    document.getElementById('cancel-delete-history-btn')?.addEventListener('click', () => { pendingDeletePeriod = null; closeSheet(document.getElementById('history-delete-confirm-modal')); });
    
    // Share & Download
    document.getElementById('download-card-btn')?.addEventListener('click', () => {
    const canvas = document.getElementById('share-canvas');
    if (!canvas) return;
    canvas.toBlob(async (blob) => {
        if (!blob) return;
        if (window.ClipboardItem && navigator.clipboard?.write) {
            try {
                await navigator.clipboard.write([
                    new ClipboardItem({ 'image/png': Promise.resolve(blob) })
                ]);
                showToast(settings.language === 'id' ? '📋 Gambar disalin ke clipboard!' : '📋 Image copied to clipboard!');
                return;
            } catch (e) {
                console.warn('Clipboard gagal, fallback ke download:', e);
            }
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = 'flagx-score.png';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast(settings.language === 'id' ? '📥 Gambar disimpan!' : '📥 Image saved!');
    }, 'image/png');
});
// GANTI listener share-card-btn
document.getElementById('share-card-btn')?.addEventListener('click', () => {
    const canvas = document.getElementById('share-canvas');
    if (!canvas) return;
    
    const score = document.getElementById('final-score')?.textContent || '0';
    const streak = parseInt(localStorage.getItem('flagx-streak') || 0);
    const shareText = shareTextOverride || `🌍 Flag-X score: +${score} XP${streak > 0 ? ` | 🔥 ${streak} day streak` : ''}!\nflag-x-project.pages.dev`;
    
    // Gunakan toBlob() callback — user gesture context tetap terjaga
    canvas.toBlob((blob) => {
        if (!blob) return;
        const file = new File([blob], 'flagx-score.png', { type: 'image/png' });
        
        if (navigator.share && navigator.canShare?.({ files: [file] })) {
            // Share dengan gambar (Android native sheet)
            navigator.share({ title: 'My Flag-X Score!', text: shareText, files: [file] })
                .catch(err => { if (err.name !== 'AbortError') copyScoreToClipboard(shareText); });
        } else if (navigator.share) {
            // Share teks + URL saja (tanpa file)
            navigator.share({ title: 'My Flag-X Score!', text: shareText, url: 'https://flag-x-project.pages.dev' })
                .catch(() => copyScoreToClipboard(shareText));
        } else {
            // Fallback: salin teks ke clipboard
            copyScoreToClipboard(shareText);
        }
    }, 'image/png');
});
    
    // Input Mode logic
    document.getElementById('type-name-submit')?.addEventListener('click', () => { const input = document.getElementById('type-name-input'); if (input && input.value.trim()) checkAnswer(input.value.trim()); });
    document.getElementById('type-name-input')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const val = document.getElementById('type-name-input').value.trim(); if (val) checkAnswer(val); } });
    
    // Settings Interactions
    // Debounced search
    let _searchDebounce;
    document.getElementById('library-search-input')?.addEventListener('input', (e) => {
        clearTimeout(_searchDebounce);
        _searchDebounce = setTimeout(() => filterLibrary(e), 300);
    });
    // Search di screen pemilihan negara (Subdivisions/Territories/Historical)
    document.querySelectorAll('.country-selector-search').forEach(input => {
        let selectorDebounce;
        input.addEventListener('input', (e) => {
            clearTimeout(selectorDebounce);
            selectorDebounce = setTimeout(() => filterCountrySelector(e.target), 200);
        });
    });
    // Offline / Online banner
    window.addEventListener('offline', () => showToast('⚠️ You are offline. Some features may not work.'));
    window.addEventListener('online',  () => showToast('✅ Back online!'));
    // PWA Install Prompt
    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        window._pwaPrompt = e;
        const hasPlayed = localStorage.getItem('flagx-quiz-history');
        const dismissed = localStorage.getItem('flagx-pwa-dismissed');
        const isStandalone = window.matchMedia('(display-mode: standalone)').matches;
        if (hasPlayed && !dismissed && !isStandalone) {
            setTimeout(showPWABanner, 2000);
        }
    });
    document.querySelectorAll('input[name="language"]').forEach(r => r.addEventListener('change', (e) => { settings.language = e.target.value; localStorage.setItem('flagx-settings', JSON.stringify(settings)); setLanguage(settings.language); updateCustomRadioUI(); }));
    
    // Quiz Setup Sheet (Level / Difficulty / Input Mode)
    document.getElementById('quiz-setup-body')?.addEventListener('click', handleQuizSetupClick);
    document.getElementById('quiz-setup-start-btn')?.addEventListener('click', confirmQuizSetup);
    document.getElementById('close-quiz-setup-btn')?.addEventListener('click', () => { quizSetup = null; closeSheet(document.getElementById('quiz-setup-sheet')); });
    
    // Profile Editing
    if(usernameInput && document.getElementById('char-count')) {
        const updateCharCount = () => { const length = usernameInput.value.length; document.getElementById('char-count').textContent = `${length}/15`; document.getElementById('char-count').style.color = length >= 15 ? 'var(--error-color)' : 'var(--subtle-text-color)'; };
        usernameInput.addEventListener('input', updateCharCount); usernameInput.addEventListener('focus', updateCharCount); updateCharCount();
        usernameInput.addEventListener('focus', () => { if (usernameActions.classList.contains('hidden')) originalUsername = usernameInput.value; usernameActions.classList.remove('hidden'); usernameActions.classList.add('flex'); });
    }
    cancelUsernameBtn?.addEventListener('click', () => { usernameInput.value = originalUsername; usernameInput.dispatchEvent(new Event('input')); usernameInput.classList.remove('shake-input'); usernameActions.classList.add('hidden'); usernameActions.classList.remove('flex'); });
    saveUsernameBtn?.addEventListener('click', async () => {
        const newName = usernameInput.value.trim();
        if (!newName) { usernameInput.classList.add('shake-input'); showToast(translations[settings.language].toastNameBlank); setTimeout(() => usernameInput.classList.remove('shake-input'), 400); return; }
        if (auth.currentUser) {
            try {
                const originalBtnText = saveUsernameBtn.innerText; saveUsernameBtn.innerText = translations[settings.language].btnSaving || "Saving..."; saveUsernameBtn.classList.add('btn-loading');
                await setDoc(doc(db, "users", auth.currentUser.uid), { username: newName }, { merge: true });
                const profileNameDisplay = document.getElementById('profile-name'); if (profileNameDisplay) profileNameDisplay.textContent = newName;
                originalUsername = newName; showToast(translations[settings.language].toastNameSaved);
                usernameActions.classList.add('hidden'); usernameActions.classList.remove('flex'); saveUsernameBtn.innerText = originalBtnText; saveUsernameBtn.classList.remove('btn-loading');
            } catch (e) { console.error(e); showToast(translations[settings.language].toastSaveFailed); saveUsernameBtn.innerText = translations[settings.language].saveBtn; saveUsernameBtn.classList.remove('btn-loading'); }
        }
    });
    // Scroll to Top
    const scrollToTopBtn = document.getElementById('scroll-to-top-btn');
    if (scrollToTopBtn) {
        window.addEventListener('scroll', () => { if (window.scrollY > 100) scrollToTopBtn.classList.add('show'); else scrollToTopBtn.classList.remove('show'); });
        scrollToTopBtn.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
    }
}
// ============================================================================
// 18. INITIALIZATION
// ============================================================================
// --- PWA INSTALL BANNER ---
function showPWABanner() {
    if (document.getElementById('pwa-banner')) return;
    const banner = document.createElement('div');
    banner.id = 'pwa-banner';
    banner.className = 'card rounded-xl p-3 flex items-center gap-2.5 shadow-xl';
    banner.innerHTML = `
        <div class="text-xl flex-shrink-0">📱</div>
        <div class="flex-1 min-w-0">
            <p class="font-bold text-sm leading-tight">Install Flag-X</p>
            <p class="pwa-banner-desc text-xs leading-tight" style="color:var(--subtle-text-color)">Play offline, faster access!</p>
        </div>
        <button onclick="installPWA()" class="btn btn-primary px-3 py-1.5 text-xs text-white font-bold flex-shrink-0">Install</button>
        <button onclick="dismissPWA()" class="flex-shrink-0 ml-1" style="color:var(--subtle-text-color)"><i class="fa-solid fa-xmark"></i></button>`;
    document.body.appendChild(banner);
    void banner.offsetWidth;
    banner.classList.add('show');
    setTimeout(() => hidePWABanner(false), 12000);
}
function hidePWABanner(markDismissed) {
    if (markDismissed) localStorage.setItem('flagx-pwa-dismissed', 'true');
    const banner = document.getElementById('pwa-banner');
    if (!banner) return;
    banner.classList.remove('show');
    banner.classList.add('hide');
    banner.addEventListener('transitionend', () => banner.remove(), { once: true });
    setTimeout(() => banner.remove(), 500);
}
function installPWA() {
    if (window._pwaPrompt) {
        window._pwaPrompt.prompt();
        window._pwaPrompt.userChoice.then(c => {
            if (c.outcome === 'accepted') showToast('🎉 Flag-X installed!');
            localStorage.setItem('flagx-pwa-dismissed', 'true');
            window._pwaPrompt = null;
        });
    }
    document.getElementById('pwa-banner')?.remove();
}
function dismissPWA() {
    hidePWABanner(true);
}
function initApp() {
    try {
        setupEventListeners();
        loadSettings();
        evaluateAchievements({ silent: true });   // pemain lama otomatis dapat Rookie / First Quiz
        updateNotificationBellUI();
        loadTotalScore();
        if (localStorage.getItem('flagx-sidebar-collapsed') === 'true') document.body.classList.add('sidebar-collapsed');
        relocateSettingsPanel();
        const desktopBreakpointMQ = window.matchMedia('(min-width: 1024px)');
        if (desktopBreakpointMQ.addEventListener) desktopBreakpointMQ.addEventListener('change', relocateSettingsPanel);
        else if (desktopBreakpointMQ.addListener) desktopBreakpointMQ.addListener(relocateSettingsPanel);
        checkDailyStreakReset();
        renderQuizModes();
        renderLibraryCategories();
        renderHomeQuickExplore();
        displayStreak();
        initFlagOfTheDay();
        initDailyChallengeBanner();
        loadHomeLeaderboardPreview();
        setTimeout(initOnboarding, 300);
        initStarterFlags();
               
        const lastScreen = localStorage.getItem('lastActiveScreen');
        if (lastScreen === 'library-display-screen') {
            const libStateRaw = localStorage.getItem('libraryState');
            if (libStateRaw) { const libState = JSON.parse(libStateRaw); showLibrary(libState.category, libState.subCategory, libState.level || 1); } else showScreen('library-categories-screen');
        } else if (lastScreen === 'results-screen') {
            const savedResult = localStorage.getItem('lastQuizResult');
            if (savedResult) {
                const data = JSON.parse(savedResult);
                const finalScoreEl = document.getElementById('final-score');
                if (finalScoreEl) animateCounter(finalScoreEl, data.score || 0);
                document.getElementById('results-message').textContent = data.msg;
                
                if(document.getElementById('res-correct')) document.getElementById('res-correct').textContent = data.correct || 0;
                if(document.getElementById('res-wrong')) document.getElementById('res-wrong').textContent = data.wrong || 0;
                if(document.getElementById('res-accuracy')) document.getElementById('res-accuracy').textContent = (data.accuracy || 0) + '%';        
                if(document.getElementById('res-avg-time')) document.getElementById('res-avg-time').textContent = data.avgTime || '-';
                
                document.getElementById('play-again-btn').onclick = () => playAgain(data);
                renderMissedFlags(data.missedFlags || []);      
                const backToMenuBtn = document.getElementById('back-to-menu-btn');
                const backToMenuLabel = document.getElementById('back-to-menu-label');
                if (backToMenuBtn && backToMenuLabel) {
                if (data.lastMode === 'bookmarks') { backToMenuLabel.setAttribute('data-translate-key', 'backToBookmarks'); backToMenuLabel.textContent = translations[settings.language].backToBookmarks; backToMenuBtn.onclick = () => showBookmarksLibrary(); } 
                else { backToMenuLabel.setAttribute('data-translate-key', 'backToQuizModes'); backToMenuLabel.textContent = translations[settings.language].backToQuizModes; backToMenuBtn.onclick = () => showScreen('quiz-modes-screen'); }
               }
                const shareBtnRestore = document.getElementById('share-score-btn');
            if (shareBtnRestore) shareBtnRestore.onclick = shareScore;
                showScreen('results-screen');
            } else { showScreen('quiz-modes-screen'); }
        } else if (lastScreen === 'quiz-screen') { showScreen('quiz-modes-screen'); }
        else if (lastScreen === 'history-screen') { if (typeof showQuizHistory === 'function') showQuizHistory(); else { renderQuizHistory(); showScreen('history-screen'); } }
        else if (lastScreen === 'leaderboard-screen') { showScreen('leaderboard-screen'); loadLeaderboard(); leaderboardBootHandled = true; }
        else if (lastScreen && lastScreen !== 'home-screen') showScreen(lastScreen);
        else showScreen('home-screen');
    } catch (error) { console.error("Error initializing app:", error); }
}
if ('serviceWorker' in navigator) { window.addEventListener('load', () => { navigator.serviceWorker.register('./sw.js').then(reg => console.log('Flag-X: Service Worker Aktif!')).catch(err => console.error('Flag-X: Service Worker Gagal:', err)); }); }
// ============================================================================
// 19. WINDOW BINDINGS (Exposing Functions to HTML Global Scope)
// ============================================================================
window.showScreen = showScreen;
window.startQuiz = startQuiz;
window.showLibrary = showLibrary;  
window.showLeaderboard = function() { showScreen('leaderboard-screen'); if (typeof loadLeaderboard === 'function') loadLeaderboard(); };
window.getFunFact = getFunFact;    
window.getFlagDetail = getFlagDetail;  
window.handleLogin = handleLogin;    
window.handleLogout = handleLogout;
window.toggleBookmarkUI = toggleBookmarkUI;
window.startBookmarkQuiz = startBookmarkQuiz;
window.showBookmarksLibrary = showBookmarksLibrary;
window.openBookmarkQuizTypeModal = openBookmarkQuizTypeModal;
window.closeBookmarkQuizTypeModal = closeBookmarkQuizTypeModal;
window.selectBookmarkQuizType = selectBookmarkQuizType;
window.openUnofficialInfoModal = openUnofficialInfoModal;
window.shareScore = shareScore;
window.closeOnboarding = closeOnboarding;
window.filterLeaderboard = filterLeaderboard;
window.setLeaderboardSort = setLeaderboardSort;
window.showQuizHistory = showQuizHistory;
window.generateShareCard = generateShareCard;
window.fuzzyMatch = fuzzyMatch;
window.getStreakMultiplier = getStreakMultiplier;
window.showStreakMilestoneModal = showStreakMilestoneModal;
window.requestNotificationPermission = requestNotificationPermission;    
window.showToast = showToast;
window.cekLeaderboard = renderLeaderboardRows;
window.loadHomeLeaderboardPreview = loadHomeLeaderboardPreview;
window.toggleSound = toggleSound;
window.openHistoryFilterModal = openHistoryFilterModal;
window.closeHistoryFilterModal = closeHistoryFilterModal;
window.selectHistoryFilter = selectHistoryFilter;
window.selectHistorySort = selectHistorySort;
window.openHistoryDeleteModal = openHistoryDeleteModal;
window.confirmHistoryDelete = confirmHistoryDelete;
window.openLevelInfo = openLevelInfo;
window.startDailyChallenge = startDailyChallenge;
window.installPWA = installPWA;
window.dismissPWA = dismissPWA;
window.openFeedbackModal = openFeedbackModal;
window.closeFeedbackModal = closeFeedbackModal;
window.selectFeedbackType = selectFeedbackType;
window.updateFeedbackCharCount = updateFeedbackCharCount;
window.submitFeedback = submitFeedback;
window.use5050Powerup = use5050Powerup;
// ============================================================================
// MEDALI LAYAR HASIL KUIS: struktur sama persis dengan medali layar Starter (.sfr-medal)
// rosette emas bergerigi + 2 pita + koin berikon bintang. Gayanya ada di quiz-game.css bagian 8.
// ============================================================================
function upgradeResultsMedal() {
    const medal = document.querySelector('#results-screen > .card > .absolute');
    if (!medal || medal.dataset.rosette) return;
    medal.dataset.rosette = '1';
    medal.setAttribute('aria-hidden', 'true');
    medal.innerHTML = '<span class="sfr-tail sfr-tail-l"></span><span class="sfr-tail sfr-tail-r"></span>' +
        '<span class="sfr-seal"><span class="sfr-coin"><i class="fa-solid fa-star"></i></span></span>';
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', upgradeResultsMedal);
else upgradeResultsMedal();

// ============================================================================
// START APP
// ============================================================================
initApp();
markAppLoadingStep('appInit');
