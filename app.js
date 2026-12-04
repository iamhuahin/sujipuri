const API_URL = "https://script.google.com/macros/s/AKfycbygeElP_CcDTeldFdvS1uOzSjHBW-xYT9g8LfHgDytpjRVm2vAfrLLvWJh0iB_xa3UVHg/exec";

// ==================== 1. INDEXED DB ====================
const DB_NAME = 'SujipuriDB';
const DB_VERSION = 1;
let dbInstance = null;

function openDB() {
  return new Promise((resolve, reject) => {
    if (dbInstance) return resolve(dbInstance);
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = e => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('subjects')) db.createObjectStore('subjects', { keyPath: 'name' });
      if (!db.objectStoreNames.contains('progress')) db.createObjectStore('progress', { keyPath: 'key' });
    };
    req.onsuccess = e => { dbInstance = e.target.result; resolve(dbInstance); };
    req.onerror = e => reject(e.target.error);
  });
}

async function dbGetAll(storeName) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function dbPut(storeName, data) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).put(data);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function dbClear(storeName) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).clear();
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

// ==================== 2. GLOBAL STATE & INIT ====================
let allSubjects = [];
let userProgress = {};
let speechDict = {};
let currentFontScale = 1.0;

let quizQueue = [];
let currentQuizIdx = 0;
let currentSubjectItems = [];
let quizConfig = {};
let timerInterval = null;
let timeRemaining = 0;
let isPaused = false;
let isAnswerRevealed = false;
let sessionStats = { correct: 0, wrongList: [] };

let modalRowIndex = 0;
let browsePage = 1;
const PAGE_SIZE = 50;

window.addEventListener('DOMContentLoaded', async () => {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  loadPreferences();
  await loadDictionary();
  await loadLocalData();
});

function loadPreferences() {
  const savedView = localStorage.getItem('sujipuri_view') || (window.innerWidth >= 1024 ? 'view-pc' : window.innerWidth >= 600 ? 'view-tablet' : 'view-mobile');
  setDeviceView(savedView);
  const savedFont = parseFloat(localStorage.getItem('sujipuri_font') || '1.0');
  applyFontScale(savedFont);
}

function setDeviceView(viewClass) {
  document.getElementById('app-shell').className = viewClass;
  localStorage.setItem('sujipuri_view', viewClass);
  document.querySelectorAll('[data-view]').forEach(b => b.classList.toggle('active', b.dataset.view === viewClass));
}

function applyFontScale(scale) {
  currentFontScale = Math.round(scale * 100) / 100;
  document.documentElement.style.setProperty('--font-scale', currentFontScale);
  localStorage.setItem('sujipuri_font', currentFontScale);

  const btnReset = document.getElementById('btn-font-reset');
  const btnInc = document.getElementById('btn-font-inc');
  if (currentFontScale <= 1.0) {
    btnReset.classList.add('active');
    btnInc.classList.remove('active');
  } else {
    btnReset.classList.remove('active');
    btnInc.classList.add('active');
  }
}

function resetFontScale() {
  applyFontScale(1.0);
}

function increaseFontScale() {
  if (currentFontScale < 1.6) {
    applyFontScale(currentFontScale + 0.15);
  }
}

// ==================== 3. SYNC & DATA LOADING ====================
async function loadLocalData() {
  const banner = document.getElementById('status-banner');
  allSubjects = await dbGetAll('subjects');
  const progArr = await dbGetAll('progress');
  userProgress = {};
  progArr.forEach(p => userProgress[p.key] = p);

  if (allSubjects.length === 0) {
    banner.innerText = 'ยังไม่มีข้อมูลในเครื่อง กำลังซิงก์จาก Google Sheets ครั้งแรก...';
    await syncFromSheet();
  } else {
    const totalQ = allSubjects.reduce((sum, s) => sum + s.items.length, 0);
    const lastSync = localStorage.getItem('sujipuri_last_sync') || '-';
    banner.innerText = `พร้อมใช้งานออฟไลน์ (${allSubjects.length} วิชา, ${totalQ} ข้อ) | ซิงก์ล่าสุด: ${lastSync}`;
    populateSubjectDropdowns();
  }
}

async function syncFromSheet() {
  const btn = document.getElementById('btn-sync');
  const banner = document.getElementById('status-banner');
  btn.disabled = true;
  btn.innerText = '⏳ กำลังซิงก์...';

  try {
    const res = await fetch(API_URL);
    const data = await res.json();
    if (data && Array.isArray(data.subjects)) {
      await dbClear('subjects');
      for (const subj of data.subjects) {
        await dbPut('subjects', subj);
      }
      allSubjects = data.subjects;
      const nowStr = new Date().toLocaleString('th-TH');
      localStorage.setItem('sujipuri_last_sync', nowStr);
      const totalQ = allSubjects.reduce((sum, s) => sum + s.items.length, 0);
      banner.innerText = `ซิงก์สำเร็จ! (${allSubjects.length} วิชา, ${totalQ} ข้อ) | อัปเดต: ${nowStr}`;
      populateSubjectDropdowns();
    }
  } catch (err) {
    banner.innerText = '⚠️ ซิงก์ไม่สำเร็จ (ใช้ข้อมูลออฟไลน์ที่มีอยู่): ' + err.message;
  } finally {
    btn.disabled = false;
    btn.innerText = '🔄 ซิงก์ข้อมูล';
  }
}

function populateSubjectDropdowns() {
  const selSetup = document.getElementById('select-subject');
  const selBrowse = document.getElementById('browse-subject');
  selSetup.innerHTML = '';
  selBrowse.innerHTML = '';

  allSubjects.forEach((s, idx) => {
    selSetup.add(new Option(`${s.name} (${s.items.length} ข้อ)`, idx));
    selBrowse.add(new Option(`${s.name} (${s.items.length} ข้อ)`, idx));
  });
  onSubjectChange();
}

function onSubjectChange() {
  const idx = document.getElementById('select-subject').value;
  const subj = allSubjects[idx];
  if (!subj) return;

  const cats = [...new Set(subj.items.map(i => i.category || 'ทั่วไป'))];
  const selCat = document.getElementById('select-category');
  selCat.innerHTML = '';
  cats.forEach(c => selCat.add(new Option(c, c)));

  document.getElementById('input-start').value = 1;
  document.getElementById('input-end').value = subj.items.length;
}

function toggleFilterInputs() {
  const val = document.querySelector('input[name="filterType"]:checked').value;
  document.getElementById('filter-range-box').classList.toggle('hidden', val !== 'range');
  document.getElementById('filter-cat-box').classList.toggle('hidden', val !== 'category');
  document.getElementById('filter-status-box').classList.toggle('hidden', val !== 'status');
}

function toggleDelayInput() {
  const lvl = document.getElementById('select-level').value;
  document.getElementById('delay-setting-box').classList.toggle('hidden', lvl !== '2');
}

// ==================== 4. TEXT-TO-SPEECH & DICTIONARY ====================
async function loadDictionary() {
  try {
    const res = await fetch('./dictionary.json');
    const data = await res.json();
    speechDict = { ...data.abbreviations, ...data.engineer_terms };
  } catch (e) {}
}

function thaiToArabic(text) {
  const map = ['๐', '๑', '๒', '๓', '๔', '๕', '๖', '๗', '๘', '๙'];
  return String(text).replace(/[๐-๙]/g, m => map.indexOf(m));
}

function arabicToThai(text) {
  const map = ['๐', '๑', '๒', '๓', '๔', '๕', '๖', '๗', '๘', '๙'];
  return String(text).replace(/[0-9]/g, m => map[parseInt(m)]);
}

function prepareSpeechText(raw) {
  if (!raw) return '';
  let text = String(raw).trim();
  const bracketMatch = text.match(/^(?:ถูกทุกข้อ|ถูกทั้งข้อ.*?)\s*\((.+)\)$/);
  if (bracketMatch) text = bracketMatch[1];

  text = thaiToArabic(text);
  const keys = Object.keys(speechDict).sort((a, b) => b.length - a.length);
  for (const k of keys) {
    const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp(escaped, 'g'), ` ${speechDict[k]} `);
  }
  return text.replace(/\s+/g, ' ').trim();
}

function speak(text) {
  if (!('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const cleanText = prepareSpeechText(text);
  if (!cleanText) return;

  const utter = new SpeechSynthesisUtterance(cleanText);
  utter.lang = 'th-TH';
  utter.rate = parseFloat(document.getElementById('select-rate').value || '1');
  window.speechSynthesis.speak(utter);
}

// ==================== 5. SCREEN NAVIGATION & QUIZ ENGINE ====================
function showScreen(name) {
  clearTimers();
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();

  // แสดงปุ่มเลือกอุปกรณ์ ปุ่มซิงก์ และแถบสถานะ เฉพาะตอนอยู่หน้าหลัก (setup) เท่านั้น
  const isHome = name === 'setup';
  document.getElementById('home-only-device').classList.toggle('hidden', !isHome);
  document.getElementById('btn-sync').classList.toggle('hidden', !isHome);
  document.getElementById('status-banner').classList.toggle('hidden', !isHome);

  ['setup', 'quiz', 'summary', 'browse'].forEach(s => {
    document.getElementById(`screen-${s}`).classList.toggle('hidden', s !== name);
  });
  if (name === 'browse') renderBrowseList();
}

function startQuiz(customQueue = null) {
  const subjIdx = document.getElementById('select-subject').value;
  const subj = allSubjects[subjIdx];
  if (!subj) return alert('กรุณาซิงก์ข้อมูลข้อสอบก่อนเริ่มติวครับ');

  currentSubjectItems = subj.items;
  quizConfig = {
    subjectName: subj.name,
    level: document.getElementById('select-level').value,
    delaySec: parseInt(document.getElementById('input-delay').value || '10'),
    tts: document.getElementById('select-tts').value === 'on'
  };

  if (customQueue) {
    quizQueue = customQueue;
  } else {
    const filterType = document.querySelector('input[name="filterType"]:checked').value;
    let filtered = [...subj.items];

    if (filterType === 'range') {
      const start = parseInt(document.getElementById('input-start').value || '1');
      const end = parseInt(document.getElementById('input-end').value || subj.items.length);
      filtered = filtered.filter(item => {
        const num = parseInt(thaiToArabic(item.no)) || item.rowIndex;
        return num >= start && num <= end;
      });
    } else if (filterType === 'category') {
      const cat = document.getElementById('select-category').value;
      filtered = filtered.filter(item => (item.category || 'ทั่วไป') === cat);
    } else if (filterType === 'status') {
      const st = document.getElementById('select-status').value;
      filtered = filtered.filter(item => {
        const p = userProgress[`${subj.name}_${item.rowIndex}`] || {};
        if (st === 'wrong') return p.wrong === true;
        if (st === 'bookmark') return p.bookmark === true;
        if (st === 'unseen') return !p.seen;
        return true;
      });
    }

    if (filtered.length === 0) return alert('ไม่พบข้อสอบตามเงื่อนไขที่เลือกครับ');

    if (document.getElementById('select-order').value === 'shuffle') {
      for (let i = filtered.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [filtered[i], filtered[j]] = [filtered[j], filtered[i]];
      }
    }
    quizQueue = filtered;
  }

  currentQuizIdx = 0;
  sessionStats = { correct: 0, wrongList: [] };
  showScreen('quiz');
  renderQuizQuestion();
}

function renderQuizQuestion() {
  clearTimers();
  isPaused = false;
  isAnswerRevealed = false;
  const item = quizQueue[currentQuizIdx];
  const progKey = `${quizConfig.subjectName}_${item.rowIndex}`;
  const prog = userProgress[progKey] || {};

  saveProgress(progKey, { seen: true });

  document.getElementById('quiz-progress').innerText = `ข้อที่ ${currentQuizIdx + 1} / ${quizQueue.length}`;
  document.getElementById('quiz-qno').innerText = `ข้อ ${item.no || item.rowIndex}`;
  document.getElementById('btn-quiz-bookmark').innerText = prog.bookmark ? '⭐ ปักหมุดแล้ว' : '☆ ปักหมุด';

  document.getElementById('quiz-question').innerText = item.question;
  document.getElementById('quiz-answer').innerText = item.answer;

  document.getElementById('quiz-answer-box').classList.add('hidden');
  document.getElementById('level3-eval-bar').classList.add('hidden');
  document.getElementById('btn-reveal').classList.remove('hidden');

  detectReferenceChips(item.question);

  if (quizConfig.tts) {
    speak(`ข้อ ${item.no} ${item.question}`);
  }

  const timerEl = document.getElementById('quiz-timer');
  const pauseBtn = document.getElementById('btn-pause-timer');
  if (quizConfig.level === '2') {
    timerEl.classList.remove('hidden');
    pauseBtn.classList.remove('hidden');
    pauseBtn.innerText = '⏸ พัก';
    startCountdown(quizConfig.delaySec, () => revealAnswer());
  } else {
    timerEl.classList.add('hidden');
    pauseBtn.classList.add('hidden');
  }
}

function revealAnswer() {
  if (isAnswerRevealed) return;
  isAnswerRevealed = true;
  clearTimers();

  const item = quizQueue[currentQuizIdx];
  document.getElementById('quiz-answer-box').classList.remove('hidden');
  document.getElementById('btn-reveal').classList.add('hidden');

  if (quizConfig.tts) {
    speak(`คำตอบคือ ${item.answer}`);
  }

  if (quizConfig.level === '3') {
    document.getElementById('level3-eval-bar').classList.remove('hidden');
  } else if (quizConfig.level === '2') {
    const timerEl = document.getElementById('quiz-timer');
    const pauseBtn = document.getElementById('btn-pause-timer');
    timerEl.classList.remove('hidden');
    pauseBtn.classList.remove('hidden');
    pauseBtn.innerText = '⏸ พัก';
    startCountdown(30, () => nextQuestion());
  }
}

function startCountdown(seconds, onComplete) {
  timeRemaining = seconds;
  updateTimerDisplay();
  timerInterval = setInterval(() => {
    if (isPaused) return;
    timeRemaining--;
    updateTimerDisplay();
    if (timeRemaining <= 0) {
      clearTimers();
      onComplete();
    }
  }, 1000);
}

function updateTimerDisplay() {
  document.getElementById('quiz-timer').innerText = `⏱ ${timeRemaining} วิ`;
}

function togglePauseTimer() {
  isPaused = !isPaused;
  document.getElementById('btn-pause-timer').innerText = isPaused ? '▶ ต่อ' : '⏸ พัก';
}

function clearTimers() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

async function recordLevel3(isCorrect) {
  const item = quizQueue[currentQuizIdx];
  const progKey = `${quizConfig.subjectName}_${item.rowIndex}`;
  await saveProgress(progKey, { wrong: !isCorrect, seen: true });

  if (isCorrect) {
    sessionStats.correct++;
  } else {
    if (!sessionStats.wrongList.some(x => x.rowIndex === item.rowIndex)) {
      sessionStats.wrongList.push(item);
    }
  }
  nextQuestion();
}

function nextQuestion() {
  if (currentQuizIdx + 1 < quizQueue.length) {
    currentQuizIdx++;
    renderQuizQuestion();
  } else {
    finishQuiz();
  }
}

function prevQuestion() {
  if (currentQuizIdx > 0) {
    currentQuizIdx--;
    renderQuizQuestion();
  }
}

function finishQuiz() {
  clearTimers();
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  showScreen('summary');

  const statsEl = document.getElementById('summary-stats');
  const retryBtn = document.getElementById('btn-retry-wrong');

  if (quizConfig.level === '3') {
    statsEl.innerText = `ทำครบ ${quizQueue.length} ข้อ | ตอบถูก ${sessionStats.correct} ข้อ | ตอบผิด ${sessionStats.wrongList.length} ข้อ`;
    retryBtn.classList.toggle('hidden', sessionStats.wrongList.length === 0);
  } else {
    statsEl.innerText = `ทบทวนครบทั้งหมด ${quizQueue.length} ข้อเรียบร้อยแล้วครับ`;
    retryBtn.classList.add('hidden');
  }
}

function retryWrongQuestions() {
  if (sessionStats.wrongList.length > 0) {
    startQuiz([...sessionStats.wrongList]);
  }
}

function exitQuiz() {
  if (confirm('ต้องการออกจากรอบติวนี้ใช่ไหมครับ?')) {
    showScreen('setup');
  }
}

function speakCurrentQuestion() {
  const item = quizQueue[currentQuizIdx];
  speak(`ข้อ ${item.no} ${item.question}`);
}

function speakCurrentAnswer() {
  const item = quizQueue[currentQuizIdx];
  speak(item.answer);
}

async function toggleBookmarkCurrent() {
  const item = quizQueue[currentQuizIdx];
  const progKey = `${quizConfig.subjectName}_${item.rowIndex}`;
  const current = (userProgress[progKey] || {}).bookmark || false;
  await saveProgress(progKey, { bookmark: !current });
  document.getElementById('btn-quiz-bookmark').innerText = !current ? '⭐ ปักหมุดแล้ว' : '☆ ปักหมุด';
}

async function saveProgress(key, patch) {
  const existing = userProgress[key] || { key, wrong: false, bookmark: false, seen: false };
  const updated = { ...existing, ...patch };
  userProgress[key] = updated;
  await dbPut('progress', updated);
}

// ==================== 6. ตัวช่วยแง้มดูข้ออ้างอิง ====================
function detectReferenceChips(questionText) {
  const container = document.getElementById('ref-chips-container');
  container.innerHTML = '';
  const regex = /ข้อ\s*([๐-๙0-9]+)/g;
  const matches = [...questionText.matchAll(regex)];

  if (matches.length === 0) {
    container.classList.add('hidden');
    return;
  }

  const uniqueNums = [...new Set(matches.map(m => m[1]))];
  uniqueNums.forEach(rawNum => {
    const arabicNum = thaiToArabic(rawNum);
    const btn = document.createElement('button');
    btn.className = 'btn-ref';
    btn.innerText = `🔍 แง้มดูข้อ ${rawNum}`;
    btn.onclick = () => openRefModalByNo(arabicNum);
    container.appendChild(btn);
  });
  container.classList.remove('hidden');
}

function openRefModalByNo(targetArabicNo) {
  let found = currentSubjectItems.find(i => thaiToArabic(i.no) === String(targetArabicNo));
  if (!found) {
    const idx = parseInt(targetArabicNo) - 1;
    found = currentSubjectItems[idx] || currentSubjectItems[0];
  }
  modalRowIndex = found.rowIndex;
  renderModalContent();
  document.getElementById('ref-modal').classList.remove('hidden');
}

function navigateModalRow(delta) {
  const currentPos = currentSubjectItems.findIndex(i => i.rowIndex === modalRowIndex);
  const nextPos = currentPos + delta;
  if (nextPos >= 0 && nextPos < currentSubjectItems.length) {
    modalRowIndex = currentSubjectItems[nextPos].rowIndex;
    renderModalContent();
  }
}

function renderModalContent() {
  const item = currentSubjectItems.find(i => i.rowIndex === modalRowIndex);
  if (!item) return;
  document.getElementById('modal-ref-title').innerText = `ข้อที่ ${item.no} (แถวที่ ${item.rowIndex} ในชีต)`;
  document.getElementById('modal-ref-q').innerText = item.question;
  document.getElementById('modal-ref-a').innerText = item.answer;
}

function closeRefModal() {
  document.getElementById('ref-modal').classList.add('hidden');
}

// ==================== 7. คลังข้อสอบ (BROWSE) ====================
function resetBrowsePage() {
  browsePage = 1;
  renderBrowseList();
}

function changeBrowsePage(delta) {
  browsePage += delta;
  if (browsePage < 1) browsePage = 1;
  renderBrowseList();
}

function renderBrowseList() {
  const subjIdx = document.getElementById('browse-subject').value;
  const subj = allSubjects[subjIdx];
  if (!subj) return;

  const filterMode = document.getElementById('browse-filter').value;
  const rawQuery = document.getElementById('browse-search').value.trim().toLowerCase();
  const queryArabic = thaiToArabic(rawQuery);
  const queryThai = arabicToThai(rawQuery);

  let filtered = subj.items.filter(item => {
    const p = userProgress[`${subj.name}_${item.rowIndex}`] || {};
    if (filterMode === 'bookmark' && !p.bookmark) return false;
    if (filterMode === 'wrong' && !p.wrong) return false;

    if (rawQuery) {
      const haystack = `${item.no} ${item.question} ${item.answer}`.toLowerCase();
      const haystackArabic = thaiToArabic(haystack);
      return haystack.includes(rawQuery) || haystack.includes(queryThai) || haystackArabic.includes(queryArabic);
    }
    return true;
  });

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  if (browsePage > totalPages) browsePage = totalPages;

  const startIdx = (browsePage - 1) * PAGE_SIZE;
  const pageItems = filtered.slice(startIdx, startIdx + PAGE_SIZE);

  document.getElementById('browse-info').innerText = `พบ ${filtered.length} ข้อ (แสดงหน้าที่ ${browsePage} จาก ${totalPages})`;
  document.getElementById('browse-page-label').innerText = `หน้า ${browsePage} / ${totalPages}`;

  const listEl = document.getElementById('browse-list');
  listEl.innerHTML = pageItems.map(item => {
    const p = userProgress[`${subj.name}_${item.rowIndex}`] || {};
    const marks = `${p.bookmark ? '⭐ ' : ''}${p.wrong ? '❌ ' : ''}`;
    return `
      <div class="browse-item">
        <div style="font-weight: 700; color: var(--gold); margin-bottom: 4px;">
          ${marks}ข้อที่ ${item.no}
        </div>
        <div class="q-text" style="font-size: 1rem; margin-bottom: 6px;">${item.question}</div>
        <div class="a-box" style="margin-top: 6px; padding: 10px;">
          <div class="a-text" style="font-size: 0.95rem;"><strong>เฉลย:</strong> ${item.answer}</div>
        </div>
      </div>
    `;
  }).join('');
}
