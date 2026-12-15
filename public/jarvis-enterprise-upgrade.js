(() => {
  "use strict";

  const style = document.createElement("style");
  style.textContent = `
    .jarvis-signal-lab{margin:1rem;padding:1rem;border:1px solid rgba(104,222,255,.22);background:rgba(4,12,22,.82);border-radius:12px}
    .jarvis-signal-lab h2{font:700 .9rem monospace;color:#68deff;margin-bottom:.7rem}
    .jarvis-signal-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:.55rem}
    .jarvis-signal{min-height:94px;border:1px solid rgba(104,222,255,.2);border-radius:9px;background:rgba(10,24,39,.8);display:grid;place-items:center;gap:.2rem;padding:.45rem;overflow:hidden}
    .jarvis-signal .art{font-size:1.65rem;line-height:1.4;display:block}
    .jarvis-signal small{font: .65rem monospace;color:#a8c8dd;text-align:center}
    .jarvis-signal[data-kind="sweep"] .art{animation:jarvis-sweep 2.2s ease-in-out infinite}
    .jarvis-signal[data-kind="reversal"] .art{animation:jarvis-moonwalk 2.8s ease-in-out infinite}
    .jarvis-signal[data-kind="snipe"] .art{animation:jarvis-target 1.8s ease-in-out infinite}
    .jarvis-signal[data-kind="flip"] .art{animation:jarvis-flip 1.9s ease-in-out infinite}
    .jarvis-signal[data-kind="whale"] .art{animation:jarvis-whale 2.7s ease-in infinite}
    @keyframes jarvis-sweep{0%,100%{transform:translateX(-9px) rotate(-18deg)}50%{transform:translateX(9px) rotate(18deg)}}
    @keyframes jarvis-moonwalk{0%,100%{transform:translateX(9px) scaleX(-1)}50%{transform:translateX(-9px) scaleX(-1)}}
    @keyframes jarvis-target{0%,100%{transform:scale(.86)}50%{transform:scale(1.18)}}
    @keyframes jarvis-flip{0%,100%{transform:rotateY(0)}50%{transform:rotateY(180deg)}}
    @keyframes jarvis-whale{0%{transform:translateY(-10px);opacity:.55}70%{transform:translateY(10px);opacity:1}100%{transform:translateY(12px);opacity:.8}}
    .jarvis-audio-controls{display:flex;align-items:center;gap:.65rem;flex-wrap:wrap;margin-top:.6rem;font: .7rem monospace;color:#9bb0c5}
    .jarvis-audio-controls input{width:100px;margin:0;padding:.35rem}
    @media(max-width:700px){.jarvis-signal-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
    @media(prefers-reduced-motion:reduce){.jarvis-signal .art{animation:none!important}}
  `;
  document.head.appendChild(style);

  const assistant = document.getElementById("assistantPanel");
  if (assistant) {
    const lab = document.createElement("section");
    lab.className = "jarvis-signal-lab";
    lab.setAttribute("aria-label", "Signal animation legend");
    lab.innerHTML = `
      <h2>ARCADE SIGNAL VISUALS · INDICATORS ONLY</h2>
      <div class="jarvis-signal-grid">
        <div class="jarvis-signal" data-kind="sweep"><span class="art" aria-hidden="true">🧹</span><small>SWEEP · LIQUIDITY</small></div>
        <div class="jarvis-signal" data-kind="reversal"><span class="art" aria-hidden="true">🕺</span><small>REVERSAL · CHANGE</small></div>
        <div class="jarvis-signal" data-kind="snipe"><span class="art" aria-hidden="true">🎯</span><small>SNIPE · TARGET</small></div>
        <div class="jarvis-signal" data-kind="flip"><span class="art" aria-hidden="true">🤸</span><small>FLIP · DIRECTION</small></div>
        <div class="jarvis-signal" data-kind="whale"><span class="art" aria-hidden="true">🐋₿</span><small>WHALE · ACTIVITY</small></div>
      </div>
      <div class="jarvis-audio-controls">
        <label for="jarvisVoiceRate">Voice speed</label>
        <input id="jarvisVoiceRate" type="range" min=".85" max="1.15" step=".05" value="1">
        <span id="jarvisVoiceRateValue">1.00×</span>
        <span>· Animations are not trade confirmations.</span>
      </div>`;
    const host = document.querySelector(".column.centercol") || assistant;
    host.appendChild(lab);
  }

  class JarvisAudioService {
    constructor() {
      this.context = null;
      this.queue = Promise.resolve();
      this.rate = 1;
      this.closed = false;
    }
    async ensureContext() {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) throw new Error("Web Audio is not supported in this browser.");
      if (!this.context || this.context.state === "closed") this.context = new AudioContextClass();
      if (this.context.state === "suspended") await this.context.resume();
      return this.context;
    }
    unlock() { return this.ensureContext(); }
    playBase64(base64) {
      if (typeof base64 !== "string" || !base64) return Promise.reject(new Error("No synthesized audio was supplied."));
      const run = async () => {
        const context = await this.ensureContext();
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const buffer = await context.decodeAudioData(bytes.buffer);
        await new Promise((resolve, reject) => {
          const source = context.createBufferSource();
          source.buffer = buffer;
          source.playbackRate.value = this.rate;
          source.connect(context.destination);
          source.onended = resolve;
          try { source.start(); } catch (error) { reject(error); }
        });
      };
      const task = this.queue.then(run);
      this.queue = task.catch(() => {});
      return task;
    }
    setRate(value) {
      const rate = Number(value);
      if (Number.isFinite(rate)) this.rate = Math.max(.85, Math.min(1.15, rate));
    }
    async close() {
      this.closed = true;
      if (this.context && this.context.state !== "closed") await this.context.close();
      this.context = null;
    }
  }

  const audio = new JarvisAudioService();
  window.JarvisAudio = audio;
  const rateInput = document.getElementById("jarvisVoiceRate");
  const rateValue = document.getElementById("jarvisVoiceRateValue");
  rateInput?.addEventListener("input", () => {
    audio.setRate(rateInput.value);
    if (rateValue) rateValue.textContent = Number(rateInput.value).toFixed(2) + "×";
  });
  window.addEventListener("pagehide", () => { void audio.close(); }, { once: true });
})();
