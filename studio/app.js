/* FoxForge Local Studio — all traffic stays on127.0.0.1 loopback. */
'use strict';

const $ = (id) => document.getElementById(id);
const src = $('src');
const out = $('out');
const stats = $('stats');
const go = $('go');
const dl = $('dl');
const copy = $('copy');
const drop = $('drop');
const fileInput = $('file');
const filename = $('filename');

let lastName = 'protected.lua';

function setStats(text, cls) {
  // textContent only — never innerHTML (CWE-79 hardening, CodeQL)
  stats.className = 'stats' + (cls ? ' ' + cls : '');
  stats.textContent = text;
}

function loadFile(f) {
  if (!f) return;
  if (f.size > 1024 * 1024) {
    setStats('file exceeds1 MB local cap', 'err');
    return;
  }
  const r = new FileReader();
  r.onload = () => {
    src.value = String(r.result);
    lastName = f.name.replace(/\.(lua|luau|txt)$/i, '') + '.obf.lua';
    filename.textContent = `loaded: ${f.name}`;
    setStats(`loaded ${f.name} (${f.size} bytes) — stays in memory`);
  };
  r.readAsText(f);
}

drop.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => loadFile(fileInput.files[0]));
['dragover', 'dragenter'].forEach((ev) => drop.addEventListener(ev, (e) => {
  e.preventDefault(); drop.classList.add('hover');
}));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => {
  e.preventDefault(); drop.classList.remove('hover');
}));
drop.addEventListener('drop', (e) => loadFile(e.dataTransfer.files[0]));

go.addEventListener('click', async () => {
  const source = src.value;
  if (!source.trim()) { setStats('nothing to obfuscate', 'err'); return; }
  go.disabled = true;
  setStats('obfuscating locally…');
  try {
    const t0 = performance.now();
    const res = await fetch('/api/protect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source,
        profile: $('profile').value,
        seed: $('seed').value.trim() || undefined,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    out.value = data.code;
    dl.disabled = false;
    copy.disabled = false;
    const s = data.stats;
    const ms = Math.round(performance.now() - t0);
    setStats(
      `✅ done in ${ms}ms · strings=${s.strings} · consts=${s.consts} · `
      + `junk=${s.junk} · cff=${s.cff} (${s.cffSegments} segs) · `
      + `vm=${s.vmFunctions} fn / ${s.vmInstructions} instr · profile=${s.profile} · build=${s.buildId}`,
    );
  } catch (e) {
    setStats(String(e.message || e), 'err');
  } finally {
    go.disabled = false;
  }
});

dl.addEventListener('click', () => {
  const blob = new Blob([out.value], { type: 'text/plain' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = lastName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});

copy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(out.value);
    setStats('copied to clipboard', 'ok');
  } catch {
    out.select();
    document.execCommand('copy');
    setStats('copied', 'ok');
  }
});
