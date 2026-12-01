const { createApp } = Vue;

const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

const STYLE_PROMPTS = {
  simple: "Explain things simply, using everyday analogies and short sentences, like to a beginner.",
  detailed: "Give thorough, well-structured explanations with examples and key terms.",
  socratic: "Act as a Socratic tutor: guide the student with short hints and questions instead of giving the full answer right away.",
};

function escapeHtml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Tiny markdown renderer (safe: escapes HTML first)
function renderMarkdown(text) {
  const blocks = [];
  let t = escapeHtml(text || "").replace(/```(\w*)\n?([\s\S]*?)```/g, (_, _l, code) => {
    blocks.push(`<pre><code>${code.replace(/\n$/, "")}</code></pre>`);
    return `\u0000${blocks.length - 1}\u0000`;
  });
  t = t
    .replace(/`([^`\n]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<i>$2</i>")
    .replace(/^#{1,6}\s+(.+)$/gm, "<p><b>$1</b></p>");
  // lists
  t = t.replace(/(?:^[-*]\s+.+(?:\n|$))+/gm, (m) =>
    "<ul>" + m.trim().split("\n").map((l) => `<li>${l.replace(/^[-*]\s+/, "")}</li>`).join("") + "</ul>");
  t = t.split(/\n{2,}/).map((p) => (/^<(ul|pre|p)/.test(p.trim()) || /^\u0000/.test(p.trim()) ? p : `<p>${p.replace(/\n/g, "<br>")}</p>`)).join("");
  return t.replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[+i]);
}

function extractJSON(text) {
  const m = text.match(/\[[\s\S]*\]/);
  if (!m) throw new Error("AI didn't return valid JSON. Try again.");
  return JSON.parse(m[0]);
}

createApp({
  data() {
    return {
      dark: document.documentElement.classList.contains("dark"),
      tab: "chat",
      tabs: [
        { id: "chat", label: "Ask AI", icon: "💬" },
        { id: "summary", label: "Summarize", icon: "📝" },
        { id: "quiz", label: "Quiz", icon: "🧠" },
        { id: "cards", label: "Flashcards", icon: "🃏" },
        { id: "timer", label: "Focus timer", icon: "⏱️" },
      ],
      settings: LS.get("sb_settings", { apiKey: "", model: "claude-sonnet-5-5" }),
      showSettings: false,
      loading: false,
      error: "",

      // chat
      messages: LS.get("sb_messages", []),
      input: "",
      style: "simple",
      suggestions: ["Explain recursion", "What is a SQL JOIN?", "Difference between stack and queue", "How does HTTP work?"],

      // summary
      notes: "",
      summary: "",

      // quiz
      quizTopic: "",
      quizCount: 5,
      quiz: [],
      qi: 0,
      picked: null,
      score: 0,
      quizDone: false,

      // flashcards
      cardTopic: "",
      cards: [],
      ci: 0,
      flipped: false,
      savedDecks: LS.get("sb_decks", []),

      // timer
      timerMode: "focus",
      secondsLeft: 25 * 60,
      running: false,
      timerId: null,
      sessions: LS.get("sb_sessions_" + new Date().toDateString(), 0),
    };
  },
  computed: {
    hasKey() { return !!this.settings.apiKey.trim(); },
    clock() {
      const m = String(Math.floor(this.secondsLeft / 60)).padStart(2, "0");
      const s = String(this.secondsLeft % 60).padStart(2, "0");
      return `${m}:${s}`;
    },
  },
  watch: {
    dark(v) { document.documentElement.classList.toggle("dark", v); },
    messages: { deep: true, handler(v) { LS.set("sb_messages", v.slice(-50)); } },
  },
  mounted() {
    this.scrollDown();
    this.themePreference = LS.get("sb_dark", null);
    this.systemTheme = window.matchMedia?.("(prefers-color-scheme: dark)");
    this.systemTheme?.addEventListener("change", this.syncSystemTheme);
  },
  beforeUnmount() {
    this.systemTheme?.removeEventListener("change", this.syncSystemTheme);
  },
  methods: {
    render: renderMarkdown,

    // Keep system changes automatic until the user explicitly chooses a theme.
    toggleTheme() {
      this.dark = !this.dark;
      this.themePreference = this.dark;
      LS.set("sb_dark", this.dark);
    },
    syncSystemTheme(event) {
      if (typeof this.themePreference !== "boolean") this.dark = event.matches;
    },

    // ---------- AI core ----------
    async ask(system, msgs, maxTokens = 1500) {
      if (!this.hasKey) return null; // demo mode
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": this.settings.apiKey.trim(),
          "anthropic-version": "2023-06-01",
          "anthropic-dangerous-direct-browser-access": "true",
        },
        body: JSON.stringify({ model: this.settings.model, max_tokens: maxTokens, system, messages: msgs }),
      });
      if (!res.ok) {
        let detail = "";
        try { detail = (await res.json()).error?.message || ""; } catch {}
        throw new Error(`API error ${res.status}${detail ? ": " + detail : ""}`);
      }
      const data = await res.json();
      return data.content.filter((b) => b.type === "text").map((b) => b.text).join("");
    },

    // ---------- Chat ----------
    async send(text) {
      const content = (text || this.input).trim();
      if (!content || this.loading) return;
      this.input = "";
      this.messages.push({ role: "user", content });
      this.scrollDown();
      this.loading = true;
      try {
        const system = `You are StudyBuddy, a friendly AI study assistant for university students. ${STYLE_PROMPTS[this.style]} Use markdown; put code in fenced code blocks. Keep answers focused.`;
        const history = this.messages.slice(-20).map(({ role, content }) => ({ role, content }));
        const reply = await this.ask(system, history);
        this.messages.push({ role: "assistant", content: reply ?? this.demoReply(content) });
      } catch (e) {
        this.messages.push({ role: "assistant", content: "⚠️ " + e.message });
      } finally {
        this.loading = false;
        this.scrollDown();
      }
    },
    demoReply(q) {
      return `**Demo mode** — no API key set, so I can't answer for real.\n\nYou asked: *${q}*\n\nOpen **⚙️ Settings** and add your Anthropic API key to get real answers.`;
    },
    scrollDown() {
      this.$nextTick(() => { const el = this.$refs.msgBox; if (el) el.scrollTop = el.scrollHeight; });
    },

    // ---------- Summary ----------
    async summarize() {
      this.loading = true; this.error = ""; this.summary = "";
      try {
        const out = await this.ask(
          "You summarize student notes. Output: a 2-sentence overview, then 'Key points' as bullets, then 'Terms to remember' as bullets.",
          [{ role: "user", content: this.notes }]);
        this.summary = out ?? "**Demo mode** — add an API key in Settings to summarize your notes.";
      } catch (e) { this.summary = "⚠️ " + e.message; }
      this.loading = false;
    },
    async makeCardsFromNotes() {
      this.loading = true; this.error = "";
      try {
        this.cards = await this.fetchCards(this.notes, true);
        this.cardTopic = "From my notes"; this.ci = 0; this.flipped = false; this.tab = "cards";
      } catch (e) { this.summary = "⚠️ " + e.message; }
      this.loading = false;
    },

    // ---------- Quiz ----------
    async makeQuiz() {
      if (!this.quizTopic.trim()) return;
      this.loading = true; this.error = ""; this.quiz = []; this.quizDone = false;
      try {
        const out = await this.ask(
          "You write multiple-choice quizzes. Reply with ONLY a JSON array, no prose. Each item: {\"q\": string, \"options\": [4 strings], \"answer\": index 0-3, \"explanation\": short string}.",
          [{ role: "user", content: `Make ${this.quizCount} questions about: ${this.quizTopic}` }], 2500);
        this.quiz = out ? extractJSON(out) : this.demoQuiz();
        this.qi = 0; this.picked = null; this.score = 0;
      } catch (e) { this.error = e.message; }
      this.loading = false;
    },
    demoQuiz() {
      return [
        { q: "Demo: Which keyword declares a constant in JavaScript?", options: ["var", "let", "const", "def"], answer: 2, explanation: "`const` declares a block-scoped constant. Add an API key for real quizzes." },
        { q: "Demo: What does CSS stand for?", options: ["Cascading Style Sheets", "Computer Style Syntax", "Creative Style System", "Colorful Style Sheets"], answer: 0, explanation: "Cascading Style Sheets." },
      ];
    },
    pick(i) {
      this.picked = i;
      if (i === this.quiz[this.qi].answer) this.score++;
    },
    nextQ() {
      if (this.qi + 1 >= this.quiz.length) { this.quizDone = true; return; }
      this.qi++; this.picked = null;
    },

    // ---------- Flashcards ----------
    async fetchCards(source, isNotes = false) {
      const out = await this.ask(
        "You create study flashcards. Reply with ONLY a JSON array of 8-12 items: {\"front\": short question/term, \"back\": concise answer}.",
        [{ role: "user", content: isNotes ? `Make flashcards from these notes:\n${source}` : `Make flashcards about: ${source}` }], 2000);
      return out ? extractJSON(out) : [
        { front: "Demo: What is a variable?", back: "A named container for a value. Add an API key for real flashcards." },
        { front: "Demo: What is a function?", back: "A reusable block of code that performs a task." },
      ];
    },
    async makeCards() {
      if (!this.cardTopic.trim()) return;
      this.loading = true; this.error = "";
      try { this.cards = await this.fetchCards(this.cardTopic); this.ci = 0; this.flipped = false; }
      catch (e) { this.error = e.message; }
      this.loading = false;
    },
    nextCard() { if (this.ci < this.cards.length - 1) { this.flipped = false; this.ci++; } },
    prevCard() { if (this.ci > 0) { this.flipped = false; this.ci--; } },
    shuffle() {
      this.cards = [...this.cards].sort(() => Math.random() - 0.5); this.ci = 0; this.flipped = false;
    },
    saveDeck() {
      this.savedDecks.unshift({ id: Date.now(), name: this.cardTopic || "Untitled deck", cards: this.cards });
      LS.set("sb_decks", this.savedDecks);
    },
    loadDeck(d) { this.cards = d.cards; this.cardTopic = d.name; this.ci = 0; this.flipped = false; },
    deleteDeck(i) { this.savedDecks.splice(i, 1); LS.set("sb_decks", this.savedDecks); },

    // ---------- Timer ----------
    setTimer(mode) {
      this.pauseTimer();
      this.timerMode = mode;
      this.secondsLeft = (mode === "focus" ? 25 : 5) * 60;
    },
    toggleTimer() { this.running ? this.pauseTimer() : this.startTimer(); },
    startTimer() {
      this.running = true;
      this.timerId = setInterval(() => {
        if (--this.secondsLeft <= 0) {
          const wasFocus = this.timerMode === "focus";
          if (wasFocus) { this.sessions++; LS.set("sb_sessions_" + new Date().toDateString(), this.sessions); }
          try { new Audio("data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=").play(); } catch {}
          this.setTimer(wasFocus ? "break" : "focus");
        }
      }, 1000);
    },
    pauseTimer() { clearInterval(this.timerId); this.running = false; },

    // ---------- Settings ----------
    saveSettings() { LS.set("sb_settings", this.settings); this.showSettings = false; },
  },
}).mount("#app");