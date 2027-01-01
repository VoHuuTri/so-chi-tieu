'use strict';
/* Sổ chi tiêu: đọc và ghi Google Sheet qua Apps Script. Không có số liệu hay khóa nào nằm trong file này. */
{
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);

  /* ---------- Định dạng ---------- */
  const num = (n) => Math.round(n).toLocaleString('vi-VN').replace('-', '−');
  const vnd = (n) => num(n) + 'đ';
  const short = (n) => {
    const a = Math.abs(n), s = n < 0 ? '−' : '';
    if (a >= 1e6) return s + (a / 1e6).toLocaleString('vi-VN', { maximumFractionDigits: 1 }) + 'tr';
    return s + Math.round(a / 1e3) + (a ? 'k' : '');
  };
  const pad = (n) => String(n).padStart(2, '0');
  const isoToday = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const DOW = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
  const dow = (iso) => new Date(iso + 'T12:00:00').getDay();
  const dm = (iso) => `${+iso.slice(8)}/${+iso.slice(5, 7)}`;
  const dayName = (iso) => `${DOW[dow(iso)]}, ${dm(iso)}`;

  /** "110.000", "110k", "1,5tr" -> số nguyên đồng; không hiểu được -> NaN */
  const parseMoney = (text) => {
    const s = String(text).toLowerCase().replace(/[\sđ]/g, '');
    const m = /^(\d+(?:[.,]\d+)?)(k|tr|triệu|m)$/.exec(s);
    if (m) return Math.round(parseFloat(m[1].replace(',', '.')) * (m[2] === 'k' ? 1e3 : 1e6));
    if (/^\d+$/.test(s) || /^\d{1,3}([.,]\d{3})+$/.test(s)) return Number(s.replace(/[.,]/g, ''));
    return NaN;
  };
  const isSum = (c) => /^=?\d+(\.\d+)?(\+\d+(\.\d+)?)*$/.test(String(c).replace(/\s/g, ''));
  const total = (c) => {
    c = String(c ?? '').replace(/\s/g, '');
    return c && isSum(c) ? c.replace(/^=/, '').split('+').reduce((a, b) => a + Number(b), 0) : 0;
  };

  /* ---------- Lưu trên máy ---------- */
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem('so:' + k)); } catch { return null; } },
    set(k, v) { try { localStorage.setItem('so:' + k, JSON.stringify(v)); } catch { /* chế độ riêng tư */ } },
    clear() { ['cfg', 'data', 'pending', 'old'].forEach((k) => localStorage.removeItem('so:' + k)); },
  };
  let cfg = store.get('cfg'), data = null, date = isoToday(), month = null, seq = 0, busy = false, seenDay = date;

  /* ---------- Nói chuyện với Apps Script ---------- */
  const okUrl = (u) => /^https:\/\/script\.google\.com\/(a\/macros\/[\w.-]+|macros)\/s\/[\w-]+\/exec$/.test(u) || (LOCAL && u === location.origin + '/exec');

  let waiting = 0;
  const loading = (n) => { waiting += n; document.body.classList.toggle('loading', waiting > 0); };

  async function call(body, c = cfg) {
    let text;
    loading(1);
    try {
      // Thân là chuỗi thường nên trình duyệt không gửi yêu cầu dò trước (Apps Script không trả lời được)
      const r = await fetch(c.url, { method: 'POST', body: JSON.stringify({ ...body, key: c.key }), signal: AbortSignal.timeout(60000) });
      text = await r.text();
    } catch {
      throw Object.assign(new Error('Không kết nối được. Kiểm tra mạng, hoặc quyền truy cập của bản triển khai phải là "Bất kỳ ai".'), { code: 'net' });
    } finally { loading(-1); }
    let o;
    try { o = JSON.parse(text); } catch {
      throw Object.assign(new Error('Google trả về trang lỗi thay vì dữ liệu. Kiểm tra lại bản triển khai Apps Script.'), { code: 'net' });
    }
    if (!o.ok) throw Object.assign(new Error(o.message), { code: o.code });
    return o;
  }

  /** Tải lại mà không có gì đổi thì giữ nguyên màn hình */
  function accept(d) {
    const same = data && drawn === place() && JSON.stringify({ ...d, readAt: 0 }) === JSON.stringify({ ...data, readAt: 0 });
    data = d; store.set('data', d);
    if (!same) render();
  }

  async function refresh(loud) {
    const mine = ++seq;
    $('sync').textContent = 'Đang tải…';
    try {
      const o = await call({ action: 'load' });
      if (mine === seq) { accept(o.data); if (loud) toast('Đã tải số liệu mới nhất từ sheet'); }
    } catch (e) {
      if (mine === seq) {
        if (e.code === 'auth') return showSetup(e.message);
        if (!data) return showSetup(e.message);
        toast(e.message, 'Thử lại', () => refresh(true));
      }
    } finally { if (mine === seq) $('sync').textContent = 'Tải lại'; }
  }

  /** Ghi một thao tác. Mỗi lần có mã riêng: gửi lại cùng mã thì sheet không ghi hai lần. */
  async function write(body, done, req = { ...body, id: crypto.randomUUID() }) {
    if (busy) throw new Error('Đang ghi khoản trước, chờ một chút.');
    busy = true; ++seq;
    $('sync').textContent = 'Đang ghi…';
    store.set('pending', { req, at: Date.now() });
    try {
      const o = await call(req);
      store.set('pending', null);
      ++seq;
      accept(o.data);
      toast(done, o.undo && 'Hoàn tác', o.undo && (() => write({ action: 'undo', target: o.undo }, 'Đã hoàn tác').catch((e) => toast(e.message))), true);
    } catch (e) {
      if (e.code === 'net') {
        toast('Mất kết nối, chưa rõ đã ghi được chưa.', 'Gửi lại', () => write(null, done, req).then(resetEntry, () => {}));
        e.message = 'Mất kết nối. Bấm "Gửi lại" ở cuối màn hình, khoản này sẽ không bị ghi hai lần.';
      } else store.set('pending', null);
      throw e;
    } finally { busy = false; $('sync').textContent = 'Tải lại'; }
  }

  let toastTimer;
  function toast(text, label, act, good) {
    const t = $('toast'), ms = label === 'Gửi lại' ? 0 : label ? 12000 : 5000;
    const hide = () => { clearTimeout(toastTimer); leave(t, { opacity: [1, 0], translate: ['0 0', '0 16px'] }, 180, () => { t.hidden = true; }); };
    still(t);
    t.innerHTML = `${good ? '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M7.5 12.5l3 3 6-6.5"/></svg>' : ''}<span>${esc(text)}</span>` + (label ? `<button>${esc(label)}</button>` : '<button aria-label="Đóng">Đóng</button>') + (label && ms ? `<i style="animation-duration:${ms}ms"></i>` : '');
    t.hidden = false;
    move(t, { opacity: [0, 1], translate: ['0 28px', '0 0'], scale: [.95, 1] }, 320);
    t.querySelector('button').onclick = () => { hide(); if (act) act(); };
    clearTimeout(toastTimer);
    if (ms) toastTimer = setTimeout(hide, ms);
  }

  /* ---------- Chuyển động ----------
   * Mỗi lần vẽ lại là thay HTML mới, nên chuyển động chạy bằng Web Animations và đi từ giá trị cũ sang giá trị mới.
   * Chỉ phần vừa đổi mới động. Máy bật "giảm chuyển động" thì mọi thứ hiện ngay. */
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const move = (el, frames, duration, o) => (!el || calm.matches || document.hidden ? null : el.animate(frames, { duration, easing: 'cubic-bezier(.22,.8,.3,1)', fill: 'backwards', ...o }));
  const still = (...els) => els.forEach((el) => el.getAnimations().forEach((a) => a.cancel()));
  /** Chạy xong mới làm `done` (ẩn, đóng). Bị `still` chen ngang thì `done` không chạy. */
  function leave(el, frames, ms, done) {
    const a = move(el, frames, ms, { fill: 'both', easing: 'cubic-bezier(.4,0,1,1)' });
    if (!a) return done();
    a.onfinish = () => { done(); a.cancel(); };
  }
  /** Nền của mục đang chọn trượt từ mục cũ sang mục mới */
  const glide = (from, to) => { if (from && to && from !== to) move(to, { left: [from.offsetLeft - to.offsetLeft + 'px', '0px'], width: [from.offsetWidth + 'px', to.offsetWidth + 'px'] }, 300, { pseudoElement: '::before' }); };
  const ready = (on, b, text) => { b.disabled = !on; b.textContent = text; on ? b.removeAttribute('aria-busy') : b.setAttribute('aria-busy', 'true'); };

  const BARS = '.bar i,.bullet i,.tl i,.months i,.pc s[class]', ROWS = '#day .it button';
  const rowKey = (b) => b.dataset.item || b.dataset.split || b.textContent;

  /** Ghi lại độ dài thanh, số lớn và các dòng trước khi vẽ lại */
  function snap(view) {
    const bars = new Map(), seen = {};
    for (const el of view.querySelectorAll(BARS)) {
      const b = el.closest('button'), card = el.closest('.cd'), head = card.id || card.querySelector('h1,h2')?.textContent || '';
      let key = b && (b.dataset.go || b.dataset.pick) || head + '|' + (b ? '' : el.closest('.debt')?.querySelector('.row>*')?.textContent || '');
      if (!(b && (b.dataset.go || b.dataset.pick))) { seen[key] = (seen[key] || 0) + 1; key += '|' + seen[key]; }
      bars.set(key, el);
    }
    const size = new Map([...bars].map(([k, el]) => [k, el.style.width || el.style.height]));
    return { bars, size, big: [...view.querySelectorAll('.big')].map((x) => x.textContent), rows: new Map([...view.querySelectorAll(ROWS)].map((b) => [rowKey(b), b.textContent])), date };
  }

  /** Số chạy từ giá trị cũ sang giá trị mới */
  function roll(el, old) {
    const end = el.textContent, read = (t) => (/^[+−]?[\d.]+đ$/.test(t) ? Number(t.replace(/[+.đ]/g, '').replace('−', '-')) : NaN), a = read(old), b = read(end);
    if (a === b || Number.isNaN(a + b) || calm.matches || document.hidden) return;
    const t0 = performance.now(), plus = (old + end).includes('+');
    const step = (t) => {
      const k = Math.min(1, Math.max(0, (t - t0) / 480)), n = Math.round(a + (b - a) * (1 - (1 - k) ** 3));
      el.textContent = k < 1 ? (plus && n > 0 ? '+' : '') + vnd(n) : end;
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  const PARTS = {
    day: '#day h1,#day .head+div',
    month: '#strip h2,#strip .tl,#stats>*,#v-lich .pager h1,.cal,.lc .sum,.lc .debt,.lc .nx,.pg b,.by-month>*,#v-tien td',
  };
  let watcher = null;

  /** how: {enter, dir} khi mở trang, {part, dir} khi đổi ngày hoặc tháng, trống khi chỉ có số liệu mới */
  function animate(view, how, was) {
    watcher?.disconnect();
    if (calm.matches || document.hidden) return;
    const now = snap(view), wait = new Map(), fresh = how?.enter || how?.part === 'month';
    const queue = (el, a) => { const c = el.closest('.cd'); if (a) { a.pause(); wait.set(c, [...(wait.get(c) || []), a]); } };
    const nth = new Map();
    for (const [key, el] of now.bars) {
      const to = now.size.get(key), from = how?.enter ? '0%' : was.size.get(key) ?? (fresh ? '0%' : to);
      if (from === to) continue;
      const c = el.closest('.cd'), i = nth.get(c) || 0; nth.set(c, i + 1);
      queue(el, move(el, { [el.style.width ? 'width' : 'height']: [from, to] }, 520, { delay: from === '0%' ? Math.min(i * 14, 320) : 0 }));
    }
    if (how?.enter || how?.part === 'month') {
      const charts = how.enter ? '.run' : '#stats .run,.by-month .run';
      view.querySelectorAll(charts).forEach((f) => {
        const s = f.querySelector('svg');
        if (s) queue(s, move(s, { clipPath: ['inset(0 100% 0 0)', 'inset(0 0 0 0)'] }, 700, { delay: 120 }));
        f.querySelectorAll('.plot i').forEach((d, i) => queue(d, move(d, { opacity: [0, 1], scale: [0, 1] }, 260, { delay: 160 + Math.min(i * 22, 500) })));
      });
    }
    if (how?.enter) view.querySelectorAll('.arc').forEach((c, i) => { const on = c.getAttribute('stroke-dasharray'); queue(c, move(c, { strokeDasharray: [`0 ${on.split(' ')[1]}`, on] }, 700, { delay: Math.min(i * 18, 260) })); });
    // Biểu đồ nằm dưới màn hình chờ cuộn tới mới chạy
    watcher = new IntersectionObserver((list, o) => list.forEach((e) => { if (e.isIntersecting) { o.unobserve(e.target); wait.get(e.target).forEach((a) => a.play()); } }), { rootMargin: '0px 0px -6% 0px' });
    wait.forEach((_, c) => watcher.observe(c));

    if (how?.enter) {
      [...view.querySelectorAll('.cd')].filter((c) => c.getBoundingClientRect().top < innerHeight).forEach((c, i) => move(c, { opacity: [0, 1], transform: [`translate(${how.dir * 22}px,${how.dir ? 0 : 14}px)`, 'none'] }, 340, { delay: Math.min(i, 5) * 45 }));
      view.querySelectorAll('.cal button').forEach((c, i) => move(c, { opacity: [0, 1], scale: [.88, 1] }, 260, { delay: 40 + i * 6 }));
    } else if (how) {
      view.querySelectorAll(how.part === 'month' ? PARTS.month : PARTS.day).forEach((x) => move(x, { opacity: [0, 1], transform: [`translateX(${how.dir * 24}px)`, 'none'] }, 280));
      if (how.part === 'day' && how.month) view.querySelectorAll('#strip h2,#strip .tl,#stats>*').forEach((x) => move(x, { opacity: [0, 1], transform: [`translateX(${how.dir * 24}px)`, 'none'] }, 280));
    } else {
      view.querySelectorAll('.big').forEach((x, i) => was.big[i] && roll(x, was.big[i]));
      if (was.date === date) view.querySelectorAll(ROWS).forEach((b) => {
        const old = was.rows.get(rowKey(b));
        if (old === b.textContent) return;
        move(b, { backgroundColor: ['#bedbd3', '#bedbd300'], boxShadow: ['0 0 0 8px #bedbd3', '0 0 0 8px #bedbd300'] }, 1400, { easing: 'ease-out' });
        if (old == null) move(b.parentElement, { opacity: [0, 1], transform: ['translateY(-12px)', 'none'] }, 320);
      });
    }
  }

  /* ---------- Điều hướng ---------- */
  const VIEWS = ['tong-quan', 'ngay', 'lich', 'xu-huong', 'tien-do', 'tien', 'su-kien'];
  const tab = () => (VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : VIEWS[0]);

  function showSetup(message) {
    for (const v of [...VIEWS, 'skel']) $('v-' + v).hidden = true;
    for (const x of ['nav', 'sync', 'open-settings']) $(x).hidden = true;
    $('v-setup').hidden = false;
    if (cfg) { $('su-url').value = cfg.url; $('su-key').value = cfg.key; }
    $('su-err').textContent = message || '';
  }

  const dayOf = (iso) => data.days.find((d) => d.date === iso);

  const place = () => tab() + date + month;
  let drawn = '', lastTab = null; // đang hiện trang, ngày và tháng nào

  function render(how) {
    if (!data) return;
    if (!dayOf(date)) date = date < data.days[0].date ? data.days[0].date : data.days[data.days.length - 1].date;
    if (month == null) month = dayOf(date).month;
    $('v-setup').hidden = $('v-skel').hidden = true;
    for (const x of ['nav', 'sync', 'open-settings']) $(x).hidden = false;
    const t = tab(), view = $('v-' + t), enter = view.hidden, was = enter ? null : snap(view), link = $('nav').querySelector('[aria-current]');
    for (const v of VIEWS) $('v-' + v).hidden = v !== t;
    document.body.classList.toggle('fab', t === 'ngay' || t === 'tong-quan');
    if (t !== 'ngay') document.body.classList.remove('sheet');
    for (const a of $('nav').children) a.hash === '#' + t ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
    glide(link, $('nav').querySelector('[aria-current]'));
    // Một phần vẽ hỏng thì vẫn giữ phần đã vẽ, và không để việc tải hay ghi sổ bị báo nhầm là thất bại
    try { ({ 'tong-quan': renderOverview, ngay: renderDay, lich: renderCal, 'xu-huong': renderTrend, 'tien-do': renderProgress, tien: renderMoney, 'su-kien': renderEvents })[t](); } catch (e) {
      console.error(e);
      toast('Một phần của trang này không hiển thị được. Số liệu trong sheet vẫn an toàn.');
    }
    animate(view, enter ? { enter: true, dir: lastTab ? Math.sign(VIEWS.indexOf(t) - VIEWS.indexOf(lastTab)) : 0 } : how, was);
    lastTab = t; drawn = place();
  }

  function goDay(iso) {
    const d = dayOf(iso);
    if (!d) return;
    const dir = Math.sign(iso > date ? 1 : iso < date ? -1 : 0), far = d.month !== month;
    date = iso; month = d.month;
    render({ part: 'day', dir, month: far });
  }
  function goMonth(n) { const dir = Math.sign(n - month); month = n; render({ part: 'month', dir }); }

  /* ---------- Ngày ---------- */
  /** Chi sinh hoạt của một ngày, không tính ví tháng và sự kiện */
  const livingOf = ({ raw: r }) => total(r.mb) + total(r.momo) + total(r.cash) - total(r.monthly) - total(r.eventAmt);
  /** Còn được tiêu hôm nay, âm là đã vượt. Ô "Còn được tiêu" của sheet dừng ở 0 nên không cho biết đã vượt bao nhiêu. */
  const leftNow = () => data.money.maxToday - data.money.spentToday;
  const dues = (d) => String(d.dueText || '').split(';').map((x) => x.trim()).filter(Boolean);
  let stripAt = null;

  function renderStrip() {
    const days = data.days.filter((d) => d.month === month), old = $('strip').querySelector('.tl'), keep = old && stripAt === month ? old.scrollLeft : null, from = old?.querySelector('[aria-pressed=true]'), fromAt = from && keep != null ? { offsetLeft: from.offsetLeft, offsetWidth: from.offsetWidth, day: from.dataset.go } : null;
    const top = Math.max(1, ...days.map((d) => Math.max(d.budget, livingOf(d))));
    $('strip').innerHTML = `<div class="head"><h2>${esc(data.months[month].name)}</h2><div class="pager">
        ${(date === data.today && month === dayOf(date).month) || !dayOf(data.today) ? '' : '<button class="quiet" data-today>Về hôm nay</button>'}
        <button class="arrow" data-month="${month - 1}" aria-label="Tháng trước" ${month ? '' : 'disabled'}>←</button>
        <button class="arrow" data-month="${month + 1}" aria-label="Tháng sau" ${month < data.months.length - 1 ? '' : 'disabled'}>→</button></div></div>
      <div class="tl">${days.map((d) => {
        const past = d.date <= data.today || d.spent != null, v = livingOf(d), bad = past && v > d.budget;
        const h = past ? v / top * 100 : d.due ? 100 : d.budget / top * 100;
        const cls = [d.date === data.today && 'now', past ? bad && 'bad' : d.due ? 'topay' : 'plan'].filter(Boolean).join(' ');
        const label = `${dayName(d.date)}: ${past ? 'đã tiêu ' + vnd(v) : 'ngân sách ' + vnd(d.budget)}${bad ? ', vượt ngân sách' : ''}${d.due ? ', phải trả ' + vnd(d.due) : ''}`;
        return `<button data-go="${d.date}" class="${cls}" aria-pressed="${d.date === date}" aria-label="${esc(label)}" title="${esc(label)}"><span><i style="height:${h}%"></i></span>${+d.date.slice(8)}<em>${DOW[dow(d.date)]}</em></button>`;
      }).join('')}</div>
      <div class="key"><span><i style="--k:var(--acc)"></i>Hôm nay</span><span><i style="--k:var(--main)"></i>Đã tiêu</span><span><i style="--k:var(--soft)"></i>Ngân sách</span><span><i style="--k:var(--sand)"></i>Ngày phải trả tiền</span>${days.some((d) => livingOf(d) > d.budget) ? '<span><i style="--k:#dcb3aa"></i>Vượt ngân sách</span>' : ''}</div>`;
    const tl = $('strip').querySelector('.tl'), on = tl.querySelector('[aria-pressed=true]');
    if (keep != null) tl.scrollLeft = keep;
    const seen = !on || (on.offsetLeft >= tl.scrollLeft && on.offsetLeft + on.offsetWidth <= tl.scrollLeft + tl.clientWidth);
    if (on && (keep == null || !seen || (fromAt && fromAt.day !== date))) tl.scrollTo({ left: on.offsetLeft - (tl.clientWidth - on.offsetWidth) / 2, behavior: keep == null || calm.matches ? 'auto' : 'smooth' });
    if (fromAt && fromAt.day !== date) glide(fromAt, on);
    stripAt = month;
  }

  /* ---------- Từng món trong ngày ---------- */
  /** Tiền vào quỹ tích lũy trong ngày, trừ tiền rút ra */
  const toFund = ({ raw: r }) => { const fund = data.accounts[1].name; return (r.moveTo === fund ? total(r.move) : 0) - (r.moveFrom === fund ? total(r.move) : 0) + (r.incomeTo === fund ? total(r.income) : 0); };
  const SPEND = { mb: 'MB Bank', momo: 'Momo trả sau', cash: 'Tiền mặt' };
  const CAT = { normal: 'Sinh hoạt', monthly: 'Ví tháng', event: 'Sự kiện' };
  const itemsOf = (d) => (data.items || []).filter((x) => x.date === d.date).sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
  const sumOf = (list) => list.reduce((a, x) => a + x.amount, 0);
  const titleOf = (x) => x.name || { Chi: 'Chi tiêu', Thu: x.cat, 'Trả nợ': 'Trả ' + x.cat, 'Chuyển': 'Chuyển tiền' }[x.kind] || x.kind;
  const aboutOf = (x) => ({
    Chi: () => [x.account, x.cat === CAT.event ? x.detail : x.cat !== CAT.normal && 'ví tháng'],
    Thu: () => [x.name && x.cat, 'vào ' + x.account],
    'Trả nợ': () => [x.name && 'Trả ' + x.cat, 'từ ' + (x.account || 'tài khoản ngoài sổ')],
    'Chuyển': () => [`${x.account} → ${x.detail}`],
  }[x.kind]?.() || []).filter(Boolean).join(', ');

  /** Tổng trong lịch của từng nơi, đặt cạnh các món đã ghi vào nhật ký */
  function buckets(d) {
    const r = d.raw, log = itemsOf(d), out = [];
    const add = (key, title, about, cell, match) => { const t = total(cell), list = log.filter(match); if (t || list.length) out.push({ key, title, about, total: t, list, left: t - sumOf(list) }); };
    for (const k in SPEND) add(k, 'Chi từ ' + SPEND[k], k === 'momo' ? 'Cộng vào nợ Momo Paylater' : '', r[k], (x) => x.kind === 'Chi' && x.account === SPEND[k]);
    add('income', 'Thu: ' + (r.incomeType || ''), 'Vào ' + (r.incomeTo || ''), r.income, (x) => x.kind === 'Thu');
    const slot = (p) => (x) => x.kind === 'Trả nợ' && x.cat === (r[p + 'Type'] || '') && x.account === (r[p + 'From'] || '');
    for (const p of ['pay1', 'pay2']) add(p, 'Trả ' + (r[p + 'Type'] || ''), 'Từ ' + (r[p + 'From'] || 'tài khoản ngoài sổ'), r[p], slot(p));
    add('lost', 'Trả nợ', '', 0, (x) => x.kind === 'Trả nợ' && !slot('pay1')(x) && !slot('pay2')(x));
    add('move', 'Chuyển tiền', `${r.moveFrom || ''} → ${r.moveTo || ''}`, r.move, (x) => x.kind === 'Chuyển');
    return out;
  }
  /** Phần ví tháng / sự kiện của ngày chưa nằm trong món nào */
  const catLeft = (d, why) => total(d.raw[why === 'monthly' ? 'monthly' : 'eventAmt']) - sumOf(itemsOf(d).filter((x) => x.kind === 'Chi' && x.cat === CAT[why]));

  function dayRows(d) {
    const all = buckets(d), li = (a, b, c) => `<li><span>${esc(a)}${b ? `<small>${esc(b)}</small>` : ''}</span><span>${c}</span></li>`;
    const rows = itemsOf(d).map((x) => `<li class="it"><button data-item="${esc(x.id)}"><span>${esc(titleOf(x))}<small>${esc(aboutOf(x))}</small></span><b>${x.kind === 'Thu' ? '+' : ''}${vnd(x.amount)}</b></button></li>`);
    for (const b of all) {
      if (b.left <= 0) continue;
      const v = (b.key === 'income' ? '+' : '') + vnd(b.left);
      if (data.items && SPEND[b.key]) rows.push(`<li><span>Chưa tách món<small>${esc(SPEND[b.key])}</small></span><span>${v}<small><button class="quiet link" data-split="${b.key}">Tách món</button></small></span></li>`);
      else rows.push(li(b.title, b.about, v));
    }
    if (catLeft(d, 'monthly') > 0) rows.push(li('Trong đó thuộc ví tháng', 'Không tính vào ngân sách ngày', vnd(catLeft(d, 'monthly'))));
    if (catLeft(d, 'event') > 0) rows.push(li('Trong đó thuộc sự kiện', d.raw.eventName, vnd(catLeft(d, 'event'))));
    const over = all.filter((b) => b.left < 0);
    return (rows.length ? `<ul class="list">${rows.join('')}</ul>` : '')
      + over.map((b) => `<p class="hint red" style="margin-top:8px">${esc(SPEND[b.key] || b.title)}: các món cộng lại nhiều hơn tổng của ngày ${vnd(-b.left)}. Mở món thừa để xóa khỏi nhật ký.</p>`).join('')
      + (data.items ? '' : '<p class="hint" style="margin-top:8px">Muốn xem từng món, hãy dán bản Code.gs mới vào Apps Script rồi triển khai phiên bản mới.</p>');
  }

  function editItem(id) {
    const x = data.items.find((i) => i.id === id);
    if (!x) return;
    // Tổng của ngày đã nhỏ hơn các món thì chỉ sửa nhật ký, không trừ tổng thêm lần nữa
    const keepTotal = buckets(dayOf(x.date)).some((b) => b.left < 0 && b.list.includes(x));
    const req = { item: id, base: x.amount, keepTotal };
    dialog(`<h2>${esc(titleOf(x))}</h2><p class="hint">${esc(dayName(x.date))}, ${esc(aboutOf(x))}</p>
      <label for="i-name">Tên món</label><input id="i-name" maxlength="300" autocomplete="off" list="names" value="${esc(x.name)}">
      <label for="i-amount">Số tiền</label><input id="i-amount" class="amount" inputmode="text" autocomplete="off" value="${num(x.amount)}">
      <p class="hint" style="margin-top:6px">${keepTotal ? 'Tổng của ngày đang nhỏ hơn các món cộng lại, nên sửa hay xóa ở đây chỉ đổi nhật ký.' : 'Sửa hay xóa món này sẽ đổi luôn tổng của ngày. Muốn đổi tài khoản thì xóa rồi ghi lại.'}</p>`, 'Lưu', async () => {
      const amount = parseMoney($('i-amount').value), note = $('i-name').value.trim();
      if (!(amount > 0)) throw new Error('Nhập số tiền lớn hơn 0.');
      if (amount !== x.amount || note !== x.name) await write({ action: 'editItem', ...req, amount, note }, 'Đã sửa món');
    }, ['Xóa món', () => write({ action: 'removeItem', ...req }, `Đã xóa "${titleOf(x)}"`)]);
  }

  function splitItem(key) {
    const d = dayOf(date), left = buckets(d).find((b) => b.key === key).left;
    const spent = total(d.raw.mb) + total(d.raw.momo) + total(d.raw.cash) - total(d.raw.monthly) - total(d.raw.eventAmt);
    const room = { normal: spent - sumOf(itemsOf(d).filter((x) => x.kind === 'Chi' && x.cat === CAT.normal)), monthly: catLeft(d, 'monthly'), event: catLeft(d, 'event') };
    const why = Object.keys(room).filter((w) => room[w] > 0), guess = why.find((w) => room[w] >= left) || why[0] || 'normal';
    dialog(`<h2>Tách món</h2><p>${esc(dayName(d.date))}, ${esc(SPEND[key])} còn <b>${vnd(left)}</b> chưa tách. Tách món không làm đổi tổng của ngày.</p>${d.raw.note ? `<p class="hint">Ghi chú của ngày: ${esc(d.raw.note)}</p>` : ''}
      <label for="i-name">Tên món</label><input id="i-name" maxlength="300" autocomplete="off" list="names">
      <label for="i-amount">Số tiền</label><input id="i-amount" class="amount" inputmode="text" autocomplete="off" value="${num(left)}">
      ${why.length > 1 ? chips('i-why', 'Tính vào', why.map((w) => [w, CAT[w]]), guess) : ''}`, 'Tách món', async () => {
      const amount = parseMoney($('i-amount').value), note = $('i-name').value.trim();
      if (!note) { $('i-name').focus(); throw new Error('Nhập tên món.'); }
      if (!(amount > 0 && amount <= left)) throw new Error(`Số tiền từ 1đ đến ${vnd(left)}.`);
      await write({ action: 'split', date: d.date, account: key, amount, note, purpose: picked('i-why') || guess }, `Đã tách "${note}"`);
    });
  }

  function renderDay() {
    renderStrip();
    const d = dayOf(date), i = data.days.indexOf(d), r = d.raw, isToday = date === data.today, living = livingOf(d), m = data.months[d.month];
    // Hôm nay lấy số của sheet, vì sheet trừ cả phần đã vượt những ngày trước
    const limit = isToday ? data.money.maxToday : d.budget;
    const left = isToday ? leftNow() : d.budget - living;
    const word = date < data.today ? (left < 0 ? 'Đã vượt ngân sách' : 'Còn dư') : isToday ? (left < 0 ? 'Hôm nay đã vượt' : 'Hôm nay còn được tiêu') : left < 0 ? 'Đã vượt' : 'Được tiêu';

    const rows = dayRows(d);

    $('day').innerHTML = `
      <div class="head"><h1>${esc(dayName(date))}</h1><div class="pager">
        <button class="arrow" data-day="${i - 1}" aria-label="Ngày trước" ${i ? '' : 'disabled'}>←</button>
        <button class="arrow" data-day="${i + 1}" aria-label="Ngày sau" ${i < data.days.length - 1 ? '' : 'disabled'}>→</button></div></div>
      <div>
        <p class="mute">${word}</p>
        <p class="big ${left < 0 ? 'red' : ''}">${vnd(Math.abs(left))}</p>
        <div class="bar" style="margin:6px 0 8px"><i class="${left < 0 ? 'over' : ''}" style="width:${limit > 0 ? Math.min(100, living / limit * 100) : living > 0 ? 100 : 0}%"></i></div>
        <p class="hint row"><span>Đã tiêu ${vnd(living)}</span><span>Ngân sách ${vnd(limit)}</span></p>
        ${d.due || d.eventPlan || d.incomePlan ? `<div class="due">
          ${d.due ? `<div class="row"><span>Phải trả trong ngày</span><b>${vnd(d.due)}</b></div>${dues(d).length ? `<p class="hint">${esc(dues(d).join(', '))}</p>` : ''}` : ''}
          ${d.incomePlan ? `<div class="row"><span>Thu nhập dự kiến</span><b>+${vnd(d.incomePlan)}</b></div>` : ''}
          ${d.eventPlan ? `<div class="row"><span>Sự kiện dự tính</span><b>${vnd(d.eventPlan)}</b></div>` : ''}</div>` : ''}
        ${d.hint ? `<p class="hint" style="margin-top:12px">${esc(d.hint)}</p>` : ''}
        <div class="part"><div class="head" style="margin:0"><h2>Đã ghi</h2><button data-edit>Sửa ngày này</button></div>
        ${rows || '<p class="mute" style="margin-top:8px">Chưa có khoản nào.</p>'}
        ${r.note ? `<p class="hint" style="margin-top:8px">Ghi chú: ${esc(r.note)}</p>` : ''}</div>
        <div class="part"><h2>Đã tiêu trong ${esc(m.name)}</h2>
        ${meter('Sinh hoạt', m.living || 0, m.livingPlan)}${m.eventPlan || m.event ? meter('Sự kiện', m.event || 0, m.eventPlan) : ''}
        ${d.run != null ? `<p class="hint">Tính đến hết ${dm(date)}, tháng đang ${d.run < 0 ? `<b class="red">vượt ${vnd(-d.run)}</b>` : `<b>dư ${vnd(d.run)}</b>`} so với ngân sách từng ngày.</p>` : ''}</div>
      </div>`;
    renderNext();
    renderStats();
    $('names').innerHTML = [...new Set((data.items || []).map((x) => x.name).filter(Boolean).reverse())].slice(0, 60).map((x) => `<option value="${esc(x)}">`).join('');
    $('entry-go').textContent = `Ghi vào ${dayName(date)}`;
    if (!$('fields').innerHTML) drawFields(); else syncEvents();
  }

  /** Khoản phải trả, tiền sẽ nhận và sự kiện gần nhất tính từ hôm nay */
  function renderNext() {
    const items = [];
    for (const x of data.days) {
      if (x.date < data.today) continue;
      const list = dues(x);
      if (x.due) items.push({ date: x.date, k: 'sand', name: list.length > 1 ? `Trả ${list.length} khoản` : list[0] || 'Khoản cố định', sub: list.length > 1 ? list.join(', ') : '', value: vnd(x.due) });
      if (x.incomePlan) items.push({ date: x.date, k: 'main', name: 'Thu nhập dự kiến', sub: '', value: '+' + vnd(x.incomePlan) });
    }
    for (const e of data.events) if (e.to >= data.today) items.push({ date: e.from < data.today ? data.today : e.from, k: 'leaf', name: e.name, sub: `Đến ${dm(e.to)}, dự tính ${vnd(e.plan)}`, value: vnd(Math.max(0, e.plan - e.spent)) });
    items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const w = data.money, ahead = walletAhead();
    $('next').innerHTML = `<h2>Sắp tới</h2>
      ${items.slice(0, 4).map((x) => `<button class="nx" data-go="${x.date}"><em style="--k:var(--${x.k})">${dm(x.date)}<small>${DOW[dow(x.date)]}</small></em><span><strong>${esc(x.name)}</strong>${x.sub ? `<small>${esc(x.sub)}</small>` : ''}</span><b>${x.value}</b></button>`).join('') || '<p class="mute" style="margin-top:8px">Không còn khoản nào phía trước.</p>'}
      <div class="part row" style="margin-top:4px"><span>${w.spare < 0 ? 'Cuối tháng này sẽ thiếu' : 'Cuối tháng này dự kiến dư'}</span><b class="${w.spare < 0 ? 'red' : ''}">${vnd(Math.abs(w.spare))}</b></div>
      ${ahead?.first ? `<p class="hint red" style="margin-top:6px">Nhưng từ ${dm(ahead.first)} ví sẽ thiếu, nhiều nhất ${vnd(-ahead.value)} vào ${dm(ahead.date)}.</p>` : ''}`;
  }

  /* ---------- Chỉ số ---------- */
  const signed = (n) => (n > 0 ? '+' : '') + vnd(n);
  const add = (list, f) => list.reduce((a, x) => a + (f(x) || 0), 0);
  const stats = (list) => `<dl class="stats">${list.filter(Boolean).map(([name, value, sub, bad]) => `<div><dt>${esc(name)}</dt><dd class="${bad ? 'red' : ''}">${value}</dd>${sub ? `<dd class="hint">${esc(sub)}</dd>` : ''}</div>`).join('')}</dl>`;

  /** Đường lũy kế chênh lệch: trên vạch 0 là còn dư, dưới là đã vượt */
  function runChart(days) {
    const pts = days.map((d, i) => ({ i, d })).filter((p) => p.d.run != null);
    const W = 600, H = 170, hi = Math.max(0, ...pts.map((p) => p.d.run)), lo = Math.min(0, ...pts.map((p) => p.d.run)), span = hi - lo || 1;
    const x = (i) => (i + .5) / days.length * W, y = (v) => 10 + (hi - v) / span * (H - 20), zero = y(0);
    const line = pts.map((p) => `${x(p.i).toFixed(1)},${y(p.d.run).toFixed(1)}`).join(' ');
    const area = `${x(pts[0].i)},${zero} ${line} ${x(pts[pts.length - 1].i)},${zero}`;
    const half = (id, top, h, c) => `<clipPath id="${id}"><rect x="0" y="${top}" width="${W}" height="${h}"/></clipPath><g clip-path="url(#${id})"><polygon points="${area}" fill="${c}" opacity=".16"/><polyline points="${line}" fill="none" stroke="${c}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/></g>`;
    return `<figure class="run"><div class="plot"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${half('run-up', 0, zero, 'var(--acc)')}${half('run-down', zero, H - zero, 'var(--red)')}<line x1="0" x2="${W}" y1="${zero}" y2="${zero}" stroke="var(--edge)" vector-effect="non-scaling-stroke"/></svg>
      ${days.map((d, i) => { const p = d.run != null, t = p ? `${dayName(d.date)}: trong ngày ${signed(d.diff)}, lũy kế ${signed(d.run)}` : ''; return p ? `<button aria-label="${esc(t)}" data-tip="${esc(t)}" class="${d.date === date ? 'on' : ''}" style="left:${i / days.length * 100}%;width:${100 / days.length}%"><i class="${d.run < 0 ? 'bad' : ''}" style="top:${y(d.run) / H * 100}%"></i></button>` : ''; }).join('')}</div>
      <div class="ax" aria-hidden="true">${days.map((d, i) => (i === 0 || i === days.length - 1 || (+d.date.slice(8) % 5 === 0 && i > 1 && i < days.length - 2) ? `<span style="left:${(i + .5) / days.length * 100}%">${+d.date.slice(8)}</span>` : '')).join('')}</div>
      <figcaption class="hint" id="run-tip">Vạch ngang là đúng ngân sách. Chỉ hoặc chạm vào một ngày để xem số.</figcaption></figure>`;
  }

  function renderStats() {
    const m = data.months[month], days = data.days.filter((d) => d.month === month), logged = days.filter((d) => d.spent != null);
    const head = `<h2>Chỉ số ${esc(m.name)}</h2>`;
    if (!logged.length) { $('stats').innerHTML = `${head}<p class="mute" style="margin-top:8px">Tháng này chưa ghi ngày nào. Ngân sách sinh hoạt là ${vnd(m.livingPlan)}.</p>`; return; }
    const now = days.some((d) => d.date === data.today), last = logged[logged.length - 1];
    // Hôm nay có thể chưa tiêu xong nên không dùng để tính trung bình
    const past = logged.filter((d) => d.date < data.today), done = past.length ? past : logged;
    const avg = add(done, livingOf) / done.length, before = past.length ? past[past.length - 1].run : 0;
    const rest = days.filter((d) => d.date >= data.today), end = before + add(rest, (d) => d.budget) - avg * rest.length;
    const bad = logged.filter((d) => d.diff < 0).length, top = logged.reduce((a, d) => (livingOf(d) > livingOf(a) ? d : a));
    const gone = days.filter((d) => d.date <= data.today), at = data.days.findIndex((d) => d.date === data.today), week = at < 0 ? [] : data.days.slice(Math.max(0, at - 6), at + 1);
    const pot = m.livingPlan - add(days, (d) => d.budget), potUsed = add(days, (d) => total(d.raw.monthly)), later = add(days, (d) => total(d.raw.momo));
    $('stats').innerHTML = `${head}<div class="st"><div>
        <p class="mute">Lũy kế chênh lệch trong tháng</p>
        <p class="big ${last.run < 0 ? 'red' : ''}">${signed(last.run)}</p>
        <p class="hint">${last.run < 0 ? 'Đã tiêu vượt' : 'Tiêu ít hơn'} ngân sách từng ngày, tính đến hết ${dm(last.date)}.${last.date === data.today && past.length ? ` Đến hôm qua: ${signed(before)}.` : ''}</p>
        ${runChart(days)}</div>
      ${stats([
        ['Trung bình mỗi ngày', vnd(avg), `Ngân sách ${vnd(add(done, (d) => d.budget) / done.length)}${done === past && now ? ', tính đến hôm qua' : ''}`, avg > add(done, (d) => d.budget) / done.length],
        now && ['Dự báo cuối tháng', `${end < 0 ? 'Vượt' : 'Dư'} ${vnd(Math.abs(end))}`, 'Nếu giữ mức trung bình này', end < 0],
        now && [week.length < 7 ? `${week.length} ngày qua` : '7 ngày qua', vnd(add(week, livingOf)), `Ngân sách ${vnd(add(week, (d) => d.budget))}`, add(week, livingOf) > add(week, (d) => d.budget)],
        ['Ngày vượt ngân sách', `${bad} ngày`, `Trong ${logged.length} ngày đã ghi`, bad > 0],
        ['Ngày tiêu nhiều nhất', vnd(livingOf(top)), dayName(top.date)],
        ['Ngày có ghi sổ', `${gone.filter((d) => d.spent != null).length}/${gone.length}`, gone.every((d) => d.spent != null) ? 'Đủ mọi ngày' : 'Ngày không tiêu gì, hãy nhập 0 ở Sửa ngày này'],
        ['Ví tháng đã dùng', vnd(potUsed), `Trong ${vnd(pot)}`, potUsed > pot],
        ['Quẹt Momo trả sau', vnd(later), 'Gồm cả sự kiện, cộng vào nợ'],
      ])}</div>`;
    chartTips($('stats').querySelector('.plot'), $('run-tip'));
  }

  /** Chỉ, chạm hoặc dùng phím Tab vào một cột thì dòng dưới biểu đồ hiện số của cột đó */
  function chartTips(plot, tip) {
    const rest0 = tip.textContent, show = (e) => { const b = e.target.closest('[data-tip]'); tip.textContent = b ? b.dataset.tip : rest0; };
    plot.onpointerover = plot.onclick = show; plot.onpointerleave = (e) => { if (e.pointerType === 'mouse') tip.textContent = rest0; };
    plot.addEventListener('focusin', show); plot.addEventListener('focusout', () => { tip.textContent = rest0; });
  }

  /* ---------- Dự báo ví ---------- */
  const RENT = 'Tiền trọ', PAYDAY = ['Lương', 'Ứng lương'], MOMO = 'Momo Paylater';
  const paysOf = (d) => ['pay1', 'pay2'].map((p) => ({ type: d.raw[p + 'Type'] || '', amount: total(d.raw[p]) }));
  const paidFor = (days, test) => add(days, (d) => add(paysOf(d), (x) => (test(x.type) ? x.amount : 0)));
  const isDebt = (type) => type !== RENT && !/^(Tất toán|Khác)/.test(type);
  /** Phần còn thiếu của một khoản. Hóa đơn thật hay lệch kế hoạch một ít, lệch trong mức `slack` thì coi như đã xong. */
  const unpaid = (due, paid, slack) => (paid >= due * (1 - slack) ? 0 : due - paid);
  /** Nợ còn phải trả của kỳ đến hạn ngày d. Sheet đã tự trừ phần trả trước ngày đến hạn. */
  const debtDue = (d) => Math.min(add(data.debts, (x) => Math.max(0, x.left)), d.date > data.today ? d.alloc[2] : unpaid(d.alloc[2], paidFor(data.days.filter((x) => x.date >= d.date && x.date <= data.today), isDebt), .02));
  /** Tháng hiện tại; ngoài khoảng của lịch thì lấy tháng gần nhất */
  const monthNow = () => dayOf(data.today)?.month ?? (data.today < data.days[0].date ? 0 : data.months.length - 1);

  /** Tên các khoản nợ cộng lại đúng bằng số phải trả. Không khớp, hay khớp nhiều cách, thì thôi không đoán. */
  function debtNames(n) {
    const open = data.debts.filter((d) => d.left > 0 && d.monthly > 0), fits = [];
    for (let set = 1; set < 1 << open.length; set++) { const some = open.filter((_, i) => set >> i & 1); if (Math.abs(add(some, (d) => d.monthly) - n) < 1e3) fits.push(some); }
    return fits.length === 1 ? fits[0].map((d) => `${d.name} ${num(d.monthly)}đ`).join(', ') : '';
  }
  /** Kỳ lớn nhất trong tháng là lương, các kỳ nhỏ hơn là ứng lương */
  function payName(d, usual) {
    const plan = data.months[d.month].incomePlan, most = Math.max(...data.days.filter((x) => x.month === d.month).map((x) => x.incomePlan));
    return plan < usual / 2 ? 'thu nhập' : d.incomePlan < most ? 'ứng lương' : plan > usual * 1.02 ? 'lương và thưởng' : 'lương';
  }

  /**
   * Ví chi tiêu từng ngày, từ hôm nay đến hết tháng sau: trừ ngân sách ngày, ví tháng, sự kiện, tiền trọ và nợ đến hạn, cộng thu nhập dự kiến.
   * Khoản đã trả hoặc lương đã nhận trong tháng này không tính lại. Chưa trừ tiền chuyển vào quỹ tích lũy.
   * Mỗi điểm có `parts`: [số tiền, lý do, khoản riêng của ngày đó hay khoản ngày nào cũng có, chi tiết], cộng lại đúng bằng mức tăng giảm của ngày.
   * o: thay đổi muốn thử { rent, day, pot, adv: {n, to, back}, extra: {n, to}, far: số tháng sau tháng này }
   */
  function walletPath(o = {}) {
    const at = data.days.findIndex((d) => d.date === data.today);
    if (at < 0) return null;
    const cur = data.days[at].month, now = data.days.filter((d) => d.month === cur), list = data.days.slice(at).filter((d) => d.month <= cur + (o.far || 1)), plan = [...now, ...list.filter((d) => d.month > cur)];
    const flow = new Map(list.map((d) => [d.date, []])), incomes = [], rents = [];
    // Khoản quá hạn thì tính vào hôm nay
    const put = (date, n, why, more) => { if (Math.round(n)) flow.get(date < data.today ? data.today : date)?.push([n, date < data.today ? `${why} hạn ${dm(date)}` : why, true, more]); };

    let paid = paidFor(now, (t) => t === RENT);
    for (const d of plan) {
      const own = d.month === cur, due = unpaid(d.alloc[1], own ? paid : 0, .15);
      if (own) paid = Math.max(0, paid - d.alloc[1]);
      if (!due) continue;
      const to = d.date >= data.today && list.find((x) => x.date > d.date && x.incomePlan >= due && +x.date.slice(8) - +d.date.slice(8) <= 15 && x.month === d.month);
      if (to) rents.push([d.date, to.date]);
      put(o.rent && to ? to.date : d.date, -due, o.rent && to ? `tiền trọ dời từ ${dm(d.date)}` : 'tiền trọ');
    }
    for (const d of plan) if (d.alloc[2]) { const n = debtDue(d); put(d.date, -n, 'trả nợ', debtNames(n)); }

    // Thưởng chỉ bù vào thu nhập dự kiến khi kế hoạch của tháng có thưởng
    const usual = data.months.map((x) => x.incomePlan).sort((a, b) => a - b)[data.months.length >> 1], types = data.months[cur].incomePlan > usual * 1.02 ? [...PAYDAY, 'Thưởng'] : PAYDAY;
    let got = add(now, (d) => (types.includes(d.raw.incomeType) ? total(d.raw.income) : 0));
    for (const d of plan) {
      const own = d.month === cur, n = unpaid(d.incomePlan, own ? got : 0, .15);
      if (own) got = Math.max(0, got - d.incomePlan);
      if (!n || d.date < data.today) continue;
      put(d.date, n, payName(d, usual));
      if (d.date > data.today) incomes.push({ date: d.date, n });
    }
    const pot = Math.max(0, add(now, potOf) - add(now, (d) => total(d.raw.monthly))), rest = Math.max(1, list.filter((d) => d.month === cur).length - 1);
    if (o.adv) { put(o.adv.to, o.adv.n, 'ứng thêm'); put(o.adv.back, -o.adv.n, 'trừ phần đã ứng'); }
    if (o.extra) put(o.extra.to, o.extra.n, 'nhận thêm');

    let w = data.money.wallet, low = null, run = null, tet = false;
    const gaps = []; // các đợt ví âm: [ngày đầu, ngày cuối]
    const points = list.map((d, i) => {
      const daily = [], each = (n, why, once) => { if (Math.round(n)) daily.push([-n, why, !!once]); };
      if (/Bắt đầu ngân sách Tết/.test(d.hint)) tet = true;
      each(i ? (o.day ? Math.min(d.budget, o.day) : d.budget) : Math.max(0, data.money.leftToday), tet ? 'sinh hoạt và ngân sách Tết' : 'sinh hoạt');
      if (/Hết ngân sách Tết/.test(d.hint)) tet = false;
      if (d.month === cur) { if (i || rest === 1 && list[1]?.month !== cur) each(pot / rest, 'phần còn lại của ví tháng'); } else if (potOf(d)) put(d.date, -Math.min(potOf(d), o.pot ?? Infinity), 'nạp ví tháng');
      for (const e of data.events) {
        const from = e.from < data.today ? data.today : e.from;
        if (d.date >= from && d.date <= e.to) each(Math.max(0, e.plan - e.spent) / Math.max(1, Math.round((new Date(e.to) - new Date(from)) / 864e5) + 1), `sự kiện "${e.name}"`, e.from === e.to);
      }
      const parts = [...flow.get(d.date), ...daily].sort((a, b) => b[2] - a[2] || Math.abs(b[0]) - Math.abs(a[0])), diff = add(parts, (x) => x[0]);
      w += diff;
      if (!low || w < low.value) low = { date: d.date, value: w };
      if (w >= 0) run = null; else if (run) run[1] = d.date; else gaps.push(run = [d.date, d.date]);
      return { date: d.date, value: w, diff, parts };
    });
    return { points, low, gaps, first: gaps[0]?.[0], end: list[list.length - 1].date, incomes, rents, days: list };
  }
  const gapText = (gaps) => gaps.map(([a, b]) => (a === b ? `ngày ${dm(a)}` : `từ ${dm(a)} đến ${dm(b)}`)).join(' và ');
  const walletAhead = () => { const p = walletPath(); return p && { ...p.low, first: p.first, end: p.end }; };

  function moneyStats() {
    const w = data.money, cur = dayOf(data.today), m = data.months[cur ? cur.month : 0], days = data.days.filter((d) => d.month === (cur ? cur.month : 0)), fund = data.accounts[1].name;
    const got = add(days, (d) => total(d.raw.income)), kept = add(days, toFund);
    const ahead = walletAhead(), all = add(data.debts, (d) => d.total), left = add(data.debts, (d) => d.left), over = data.debts.filter((d) => d.left <= 0).length;
    return `<div class="cd"><h2>Chỉ số chính</h2>${stats([
      ahead && ['Ví chi tiêu thấp nhất', vnd(ahead.value), ahead.first ? `Ngày ${dm(ahead.date)}, bắt đầu thiếu từ ${dm(ahead.first)}` : `Ngày ${dm(ahead.date)}, tính đến ${dm(ahead.end)}`, ahead.value < 0],
      ['Tài sản ròng ước tính', vnd(w.net), 'Tiền đang có trừ nợ theo kế hoạch', w.net < 0],
      [`Quỹ ${fund}`, vnd(w.saved), `Kế hoạch cuối ${m.name}: ${vnd(m.savedPlan)}`, w.saved < m.savedPlan],
      [`Thu nhập ${m.name}`, vnd(got), `Dự kiến ${vnd(m.incomePlan)}`],
      ['Tỷ lệ tích lũy', got ? Math.round(kept / got * 100) + '%' : 'Chưa có', `Phần thu nhập tháng này vào ${fund}, mục tiêu 20%`],
      ['Nợ đã giảm', `${(all ? (1 - left / all) * 100 : 0).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}%`, `Trong ${vnd(all)}`],
      ['Khoản nợ đã xong', `${over}/${data.debts.length}`, `Còn ${data.debts.length - over} khoản`],
    ])}${ahead ? '<p class="hint" style="margin-top:14px">Ví thấp nhất tính cả tiền trọ, nợ, ngân sách ngày, ví tháng, sự kiện và thu nhập dự kiến, từ nay đến hết tháng sau.</p>' : ''}</div>`;
  }

  /** Trên điện thoại khung nhập là một tấm trượt lên từ dưới */
  const sheetOpen = () => document.body.classList.contains('sheet');
  function sheet(open) {
    const e = $('entry'), s = $('shade'), c = document.body.classList;
    still(e, s);
    if (open) {
      c.add('sheet');
      move(e, { transform: ['translateY(100%)', 'none'] }, 360);
      move(s, { opacity: [0, 1] }, 260);
    } else {
      leave(s, { opacity: [1, 0] }, 200, () => {});
      leave(e, { transform: ['none', 'translateY(100%)'] }, 220, () => c.remove('sheet'));
    }
    (open ? $('amount') : $('open-entry')).focus({ preventScroll: true });
  }
  $('open-entry').onclick = () => sheet(true);
  $('entry-close').onclick = $('shade').onclick = () => sheet(false);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('dlg').open && sheetOpen()) sheet(false); });

  const meter = (name, used, plan) => `<div class="debt"><div class="row"><b>${esc(name)}</b><span>${vnd(used)} / ${vnd(plan)}</span></div>
    <div class="bar"><i class="${used > plan ? 'over' : ''}" style="width:${plan > 0 ? Math.min(100, used / plan * 100) : used ? 100 : 0}%"></i></div></div>`;

  /* ---------- Khung nhập ---------- */
  const opts = (list, sel, blank) => (blank != null ? `<option value="">${esc(blank)}</option>` : '') + list.map((x) => `<option ${x === sel ? 'selected' : ''}>${esc(x)}</option>`).join('');
  const select = (id, label, list, sel, blank) => `<div><label for="${id}">${label}</label><select id="${id}">${opts(list, sel, blank)}</select></div>`;
  const chips = (name, label, list, sel) => `<fieldset><legend>${label}</legend><div class="chips">${list.map(([v, t]) => `<label><input type="radio" name="${name}" value="${v}" ${v === sel ? 'checked' : ''}><span>${t}</span></label>`).join('')}</div></fieldset>`;
  const kind = () => document.querySelector('[name=kind]:checked').value;
  const picked = (n) => document.querySelector(`[name=${n}]:checked`)?.value;
  const OUTSIDE = 'Ngân hàng khác, ngoài sổ';

  function drawFields() {
    $('note-label').textContent = kind() === 'spend' ? 'Tên món' : 'Ghi chú';
    $('note').placeholder = kind() === 'spend' ? 'Ví dụ: Ăn trưa' : '';
    const L = data.lists, last = store.get('last') || {};
    $('fields').innerHTML = {
      spend: () => chips('acc', 'Trả bằng', [['mb', 'MB Bank'], ['momo', 'Momo trả sau'], ['cash', 'Tiền mặt']], last.acc || 'mb')
        + chips('purpose', 'Tính vào', [['normal', 'Sinh hoạt'], ['monthly', 'Ví tháng'], ['event', 'Sự kiện']], 'normal')
        + '<p class="hint" id="purpose-hint" style="margin-top:6px"></p><div id="ev-wrap" hidden></div>',
      income: () => `<div class="two">${select('in-type', 'Loại thu', L.incomeTypes, 'Lương')}${select('in-acc', 'Vào tài khoản', L.accounts, 'MB Bank')}</div>`,
      pay: () => `<div class="two">${select('pay-type', 'Trả khoản', L.payTypes, null, 'Chọn khoản')}${select('pay-from', 'Trả từ', L.accounts, 'MB Bank', OUTSIDE)}</div><p class="hint" id="pay-hint" style="margin-top:6px"></p>`,
      move: () => `<div class="two">${select('mv-from', 'Từ', L.accounts, 'MB Bank')}${select('mv-to', 'Đến', L.accounts, 'BIDV')}</div>`,
    }[kind()]();
    syncEvents();
  }

  /** Cập nhật danh sách sự kiện và dòng giải thích mà không xóa chữ đang gõ */
  function syncEvents() {
    const w = $('ev-wrap');
    if (!w) return;
    const p = picked('purpose'), keep = $('ev-name')?.value;
    $('purpose-hint').textContent = { normal: 'Trừ vào ngân sách của ngày.', monthly: 'Điện thoại, đăng ký số, học lái, mua sắm… Không trừ ngân sách ngày.', event: 'Trừ vào dự tính của sự kiện, không trừ ngân sách ngày.' }[p];
    w.hidden = p !== 'event';
    if (p !== 'event') return;
    const near = data.events.find((e) => e.to >= date);
    w.innerHTML = data.lists.events.length ? select('ev-name', 'Sự kiện', data.lists.events, keep || near?.name) : '<p class="err">Chưa có sự kiện nào. Thêm ở trang Sự kiện trước.</p>';
  }

  function resetEntry() { $('amount').value = ''; $('note').value = ''; $('entry-err').textContent = ''; }

  let kindAt = null;
  $('entry').addEventListener('change', (e) => {
    if (e.target.name === 'kind') {
      $('entry-err').textContent = ''; drawFields();
      const tabs = [...$('entry').querySelectorAll('.seg span')], on = e.target.nextElementSibling, dir = Math.sign(tabs.indexOf(on) - tabs.indexOf(kindAt || tabs[0]));
      move(on, { transform: [`translateX(${(tabs.indexOf(kindAt || tabs[0]) - tabs.indexOf(on)) * 100}%)`, 'none'] }, 280, { pseudoElement: '::before' });
      move($('fields'), { opacity: [0, 1], transform: [`translateX(${dir * 18}px)`, 'none'] }, 260);
      kindAt = on;
    }
    if (e.target.name === 'purpose') { syncEvents(); move($('ev-name')?.parentElement, { opacity: [0, 1], transform: ['translateY(-8px)', 'none'] }, 220); }
    if (e.target.id === 'pay-type') {
      const d = data.debts.find((x) => x.name === e.target.value);
      if (d) {
        const due = d.name === 'Momo Paylater' ? d.left : Math.min(d.monthly, d.left);
        $('pay-hint').textContent = `Còn nợ ${vnd(d.left)}, kỳ này ${vnd(due)}.`;
        if (!$('amount').value && due > 0) $('amount').value = num(due);
      } else $('pay-hint').textContent = '';
    }
  });

  const tidyMoney = (el) => { const n = parseMoney(el.value); if (n >= 0) el.value = num(n); };
  document.addEventListener('focusout', (e) => { if (e.target.matches?.('.amount,.money')) tidyMoney(e.target); });

  $('entry').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('entry-err'), amount = parseMoney($('amount').value), k = kind(), note = $('note').value.trim();
    err.textContent = '';
    if (!(amount > 0)) { err.textContent = 'Nhập số tiền lớn hơn 0, ví dụ 45k.'; $('amount').focus(); return; }
    const q = { action: k, date, amount, note };
    if (k === 'spend') {
      Object.assign(q, { account: picked('acc'), purpose: picked('purpose') });
      if (q.purpose === 'event') { q.event = $('ev-name')?.value; if (!q.event) { err.textContent = 'Chọn sự kiện.'; return; } }
      store.set('last', { acc: q.account });
    }
    if (k === 'income') Object.assign(q, { type: $('in-type').value, account: $('in-acc').value });
    if (k === 'pay') { Object.assign(q, { type: $('pay-type').value, account: $('pay-from').value }); if (!q.type) { err.textContent = 'Chọn khoản cần trả.'; return; } }
    if (k === 'move') { Object.assign(q, { from: $('mv-from').value, to: $('mv-to').value }); if (q.from === q.to) { err.textContent = 'Hai tài khoản đang trùng nhau.'; return; } }
    const b = $('entry-go');
    ready(false, b, 'Đang ghi…');
    try {
      await write(q, `Đã ghi ${note ? note + ' ' : ''}${vnd(amount)} vào ${dayName(q.date)}`);
      resetEntry();
      if (k === 'pay') drawFields();
      if (sheetOpen()) sheet(false);
    } catch (x) { err.textContent = x.message; } finally { ready(true, b, `Ghi vào ${dayName(date)}`); }
  });

  /* ---------- Sửa cả ngày ---------- */
  function editDay() {
    const d = dayOf(date), r = d.raw, L = data.lists, forDate = date;
    const money = (f, label) => {
      const raw = r[f] || '', ok = !raw || isSum(raw);
      return `<div><label for="f-${f}">${label}</label><input id="f-${f}" data-f="${f}" autocomplete="off" inputmode="text" value="${esc(raw.replace(/^=/, ''))}" ${ok ? '' : 'disabled title="Ô này chứa công thức riêng, sửa trong Google Sheet"'}></div>`;
    };
    const pick = (f, label, list, blank = 'Để trống') => `<div><label for="f-${f}">${label}</label><select id="f-${f}" data-f="${f}">${opts(list.includes(r[f]) || !r[f] ? list : [...list, r[f]], r[f], blank)}</select></div>`;
    dialog(`<h2>Sửa ${esc(dayName(date))}</h2>
      <p class="hint">Nhiều khoản trong một ô thì cộng lại, ví dụ 40000+25000. Xóa trống để bỏ.</p>
      <h3>Chi tiêu</h3><div class="two">${money('mb', 'MB Bank')}${money('momo', 'Momo trả sau')}${money('cash', 'Tiền mặt')}${money('monthly', 'Trong đó ví tháng')}${money('eventAmt', 'Trong đó sự kiện')}${pick('eventName', 'Sự kiện', L.events)}</div>
      <h3>Thu nhập</h3><div class="two">${money('income', 'Số tiền')}${pick('incomeType', 'Loại thu', L.incomeTypes)}${pick('incomeTo', 'Vào tài khoản', L.accounts)}</div>
      <h3>Trả nợ và khoản cố định</h3><div class="two">${['pay1', 'pay2'].map((p, i) => money(p, `Khoản ${i + 1}`) + pick(p + 'Type', 'Loại', L.payTypes) + pick(p + 'From', 'Trả từ', L.accounts, OUTSIDE) + '<div></div>').join('')}</div>
      <h3>Chuyển tiền</h3><div class="two">${money('move', 'Số tiền')}<div></div>${pick('moveFrom', 'Từ', L.accounts)}${pick('moveTo', 'Đến', L.accounts)}</div>
      <label for="f-note">Ghi chú</label><textarea id="f-note" data-f="note" rows="3" maxlength="1000">${esc(r.note)}</textarea>`, 'Lưu ngày này', async (box) => {
      const changes = {}, base = {};
      for (const el of box.querySelectorAll('[data-f]')) {
        if (el.disabled) continue;
        const f = el.dataset.f, was = r[f] || '';
        let v = el.value.trim();
        if (el.tagName === 'INPUT') {
          if (v) {
            const parts = v.replace(/^=/, '').split('+').map(parseMoney);
            if (parts.some((n) => !(n >= 0))) { el.focus(); throw new Error('Số tiền chưa đúng: ' + v); }
            v = parts.join('+');
          }
          if (v === was.replace(/^=/, '').replace(/\s/g, '')) continue;
        } else if (v === was.trim()) continue;
        changes[f] = v; base[f] = was;
      }
      if (!Object.keys(changes).length) return;
      await write({ action: 'saveDay', date: forDate, changes, base }, `Đã lưu ${dayName(forDate)}`);
    });
  }

  function closeDialog() {
    const g = $('dlg'), form = g.firstChild;
    if (!g.open || 'out' in g.dataset) return;
    g.dataset.out = '';
    leave(g, { opacity: [1, 0], transform: ['none', 'translateY(16px) scale(.97)'] }, 170, () => { delete g.dataset.out; if (g.firstChild === form) g.close(); });
  }
  $('dlg').addEventListener('cancel', (e) => { e.preventDefault(); closeDialog(); });

  function dialog(html, ok, save, extra) {
    const g = $('dlg'), open = g.open;
    still(g); delete g.dataset.out;
    g.innerHTML = `<form novalidate>${html}<p class="err" role="alert" style="margin-top:14px"></p><div class="acts"><button type="button" data-close>${ok ? 'Hủy' : 'Đóng'}</button>${extra ? `<button type="button" class="red" data-extra>${extra[0]}</button>` : ''}${ok ? `<button class="main">${ok}</button>` : ''}</div></form>`;
    const form = g.firstChild;
    g.querySelector('[data-close]').onclick = closeDialog;
    const run = async (b, act) => {
      const err = form.querySelector('.acts').previousElementSibling, text = b.textContent, all = form.querySelectorAll('.acts button:not([data-close])');
      all.forEach((x) => { x.disabled = true; }); ready(false, b, 'Đang ghi…'); err.textContent = '';
      try { await act(form); if (g.firstChild === form) closeDialog(); } catch (x) { err.textContent = x.message; ready(true, b, text); all.forEach((y) => { y.disabled = false; }); }
    };
    form.onsubmit = (e) => { e.preventDefault(); if (save) run(g.querySelector('.acts .main'), save); };
    if (extra) g.querySelector('[data-extra]').onclick = (e) => run(e.target, extra[1]);
    if (!open) g.showModal(); else move(form, { opacity: [0, 1], transform: ['translateX(18px)', 'none'] }, 240);
  }

  /* ---------- Lịch ---------- */
  const billOf = (d) => d.alloc[1] + d.alloc[2] + d.alloc[6]; // tiền trọ, nợ đến hạn, tất toán
  const potOf = (d) => Math.max(0, d.due - billOf(d)); // nạp ví tháng
  const paidOf = (d) => total(d.raw.pay1) + total(d.raw.pay2);

  /** Dòng nhỏ trong ô ngày. Chữ trong <em> được ẩn trên điện thoại */
  function cellNotes(d) {
    const tiny = (n) => (n < 1e7 ? short(n) : `<em>${short(n)}</em><i>${Math.round(n / 1e6)}tr</i>`);
    const out = [], put = (word, n, cls) => out.push(`<small class="${cls || ''}"><em>${word} </em>${n}</small>`);
    if (d.spent != null) put(d.diff < 0 ? 'vượt' : 'dư', (d.diff < 0 ? '−' : '+') + short(Math.abs(d.diff)), d.diff < 0 ? 'red' : 'ok');
    const paid = paidOf(d), got = total(d.raw.income);
    if (paid) put('trả', '−' + tiny(paid)); else if (billOf(d) && d.date >= data.today) put('trả', '−' + tiny(billOf(d)));
    if (got) put('thu', '+' + tiny(got)); else if (d.incomePlan && d.date >= data.today) put('thu', '+' + tiny(d.incomePlan));
    return out.join('');
  }

  /** Chia ngày trong tháng thành tuần, bắt đầu từ thứ hai */
  function weeksOf(days) {
    const out = [];
    for (const d of days) { if (!out.length || dow(d.date) === 1) out.push([]); out[out.length - 1].push(d); }
    return out;
  }

  function monthPlan(days) {
    const rows = [], put = (d, k, name, sub, value) => rows.push({ date: d.date, k, name, sub, value });
    for (const d of days) {
      const list = dues(d), fund = d.alloc[3] + d.alloc[4];
      if (d.due) put(d, 'sand', list.length > 1 ? `Trả ${list.length} khoản` : list[0] || 'Khoản cố định', list.length > 1 ? list.join(', ') : '', vnd(d.due));
      if (d.incomePlan) put(d, 'main', 'Thu nhập dự kiến', '', '+' + vnd(d.incomePlan));
      if (Math.round(fund)) put(d, 'soft', fund > 0 ? `Để dành vào ${data.accounts[1].name}` : `Rút ${data.accounts[1].name} để bù thiếu`, '', vnd(Math.abs(fund)));
    }
    const from = days[0].date, to = days[days.length - 1].date;
    for (const e of data.events) if (e.from && e.to >= from && e.from <= to) rows.push({ date: e.from < from ? from : e.from, k: 'leaf', name: e.name, sub: `${dm(e.from)} đến ${dm(e.to)}, đã chi ${vnd(e.spent)}`, value: vnd(e.plan) });
    return rows.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
  }

  function renderCal() {
    const days = data.days.filter((d) => d.month === month), m = data.months[month], fund = data.accounts[1].name;
    const lead = (dow(days[0].date) + 6) % 7, logged = days.filter((d) => d.spent != null), last = logged[logged.length - 1];
    const budget = add(days, (d) => d.budget), pot = add(days, potOf), kept = add(days, toFund);
    const spent = add(logged, (d) => d.spent);
    const rows = [
      ['Sinh hoạt hằng ngày', add(days, livingOf), budget, 1],
      ['Ví tháng', add(days, (d) => total(d.raw.monthly)), pot, 1],
      ['Sự kiện', add(days, (d) => total(d.raw.eventAmt)), m.eventPlan, 1],
      ['Tiền trọ và trả nợ', add(days, paidOf), add(days, billOf)],
      ['Thu nhập', add(days, (d) => total(d.raw.income)), m.incomePlan],
      [`Để dành vào ${fund}`, kept, add(days, (d) => d.alloc[3] + d.alloc[4])],
    ];
    const weeks = weeksOf(days).map((w) => {
      const done = w.filter((d) => d.spent != null), used = add(w, livingOf), plan = add(w, (d) => d.budget), diff = add(done, (d) => d.diff), here = w.some((d) => d.date === data.today);
      return `<div class="debt"><div class="row"><b>${w.length > 1 ? +w[0].date.slice(8) : dm(w[0].date)}${w.length > 1 ? ` đến ${dm(w[w.length - 1].date)}` : ''}</b><span>${done.length ? `${num(used)} / ` : ''}${vnd(plan)}</span></div>
        <div class="bar"><i class="${used > plan ? 'over' : ''}" style="width:${plan > 0 ? Math.min(100, used / plan * 100) : 0}%"></i></div>
        <p class="hint">${here ? '<b>Tuần này.</b> ' : ''}${done.length ? `${diff < 0 ? `<span class="red">Vượt ${vnd(-diff)}</span>` : `Dư ${vnd(diff)}`} sau ${done.length} ngày đã ghi` : 'Chưa ghi ngày nào'}</p></div>`;
    }).join('');
    const plan = monthPlan(days), by = Object.keys(SPEND).map((k) => [SPEND[k], add(days, (d) => total(d.raw[k]))]);
    $('v-lich').innerHTML = `<div class="lc"><div class="col"><div class="cd"><div class="pager" style="max-width:420px;margin:auto">
        <button class="arrow" data-month="${month - 1}" aria-label="Tháng trước" ${month ? '' : 'disabled'}>←</button>
        <h1 style="flex:1;text-align:center">${esc(m.name)}</h1>
        <button class="arrow" data-month="${month + 1}" aria-label="Tháng sau" ${month < data.months.length - 1 ? '' : 'disabled'}>→</button></div>
      <div class="cal">${['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'].map((x) => `<b>${x}</b>`).join('')}${'<span></span>'.repeat(lead)}
      ${days.map((d) => {
        const has = d.spent != null, bad = has && d.diff < 0, bill = billOf(d), paid = paidOf(d), got = total(d.raw.income);
        const label = `${dayName(d.date)}: ${has ? `đã chi ${vnd(d.spent)}, ${bad ? 'vượt' : 'dư'} ${vnd(Math.abs(d.diff))}` : 'ngân sách ' + vnd(d.budget)}${paid ? ', đã trả ' + vnd(paid) : bill ? ', phải trả ' + vnd(bill) : ''}${got ? ', đã thu ' + vnd(got) : d.incomePlan ? ', dự kiến thu ' + vnd(d.incomePlan) : ''}${d.eventPlan ? ', có sự kiện' : ''}`;
        return `<button data-open="${d.date}" aria-label="${esc(label)}" title="${esc(label)}" class="${has ? 'done' : bill ? 'duo' : ''} ${bad ? 'bad' : ''} ${d.date === data.today ? 'now' : ''}"><span>${+d.date.slice(8)}${d.eventPlan ? '<i class="dot"></i>' : ''}</span><span class="v">${short(has ? d.spent : d.budget)}${cellNotes(d)}</span></button>`;
      }).join('')}</div>
      <div class="key"><span><i style="--k:var(--soft)"></i>Số đã chi</span><span><i style="--k:var(--sand)"></i>Ngày phải trả tiền</span><span><i class="dot"></i>Có sự kiện</span><span>Ô trắng: ngân sách ngày</span></div>
      <p class="hint" style="margin-top:8px">Dòng nhỏ trong ô: dư hoặc vượt so với ngân sách ngày, rồi tiền phải trả (−) và tiền thu (+).</p></div>
      <div class="cd"><h2>Lịch tiền trong tháng</h2>${plan.map((x) => `<button class="nx" data-open="${x.date}"><em style="--k:var(--${x.k})">${dm(x.date)}<small>${DOW[dow(x.date)]}</small></em><span><strong>${esc(x.name)}</strong>${x.sub ? `<small>${esc(x.sub)}</small>` : ''}</span><b>${x.value}</b></button>`).join('') || '<p class="mute" style="margin-top:8px">Tháng này không có khoản nào theo kế hoạch.</p>'}</div></div>
      <div class="col"><div class="cd"><h2>Tổng kết ${esc(m.name)}</h2>
        <table class="sum"><thead><tr><th></th><th>Thực tế</th><th>Kế hoạch</th></tr></thead><tbody>${rows.map(([n, v, p, cap]) => `<tr><th>${esc(n)}</th><td class="${cap && v > p ? 'red' : ''}">${num(v)}</td><td>${num(p)}</td></tr>`).join('')}</tbody></table>
        ${last ? `<div class="part row" style="margin-top:0"><span>Lũy kế chênh lệch</span><b class="${last.run < 0 ? 'red' : ''}">${signed(last.run)}</b></div>` : ''}</div>
      <div class="cd"><h2>Sinh hoạt theo tuần</h2>${weeks}</div>
      <div class="cd"><div class="row"><h2>Đã chi từ đâu</h2>${spent ? `<b>${vnd(spent)}</b>` : ''}</div>${spent ? `<p class="hint">Mọi khoản chi trong tháng, chưa gồm tiền trọ và trả nợ.</p>
        ${by.map(([n, v]) => `<div class="debt"><div class="row"><span>${esc(n)}</span><span><b>${vnd(v)}</b> (${Math.round(v / spent * 100)}%)</span></div><div class="bar"><i style="width:${v / spent * 100}%"></i></div></div>`).join('')}` : '<p class="mute" style="margin-top:8px">Tháng này chưa ghi khoản chi nào.</p>'}</div></div></div>`;
  }

  /* ---------- Tiến độ: các chỉ số và biểu đồ của sheet "Tiến độ" ---------- */
  const pct = (n) => Math.round(n * 100) + '%';

  /** Vạch chia tròn số cho trục dọc */
  function scale(max) {
    const raw = Math.max(max, 1) / 4, p = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].find((k) => k * p >= raw) * p;
    const n = Math.max(1, Math.ceil(max / step));
    return { top: n * step, ticks: Array.from({ length: n + 1 }, (_, i) => i * step) };
  }

  /** Cột là thực tế, đường là kế hoạch. Có `pair` thì kế hoạch cũng là cột, đứng cạnh thực tế. */
  function planChart(title, note, pts, pair, cls = '') {
    const { top, ticks } = scale(Math.max(...pts.map((p) => Math.max(p.plan, p.real || 0)))), n = pts.length, y = (v) => Math.max(0, v) / top * 100;
    const bar = (v, cls) => (v == null ? '<s></s>' : `<s class="${cls}" style="height:${y(v)}%"></s>`);
    return `<div class="cd ${cls}"><h2>${esc(title)}</h2><p class="hint">${esc(note)}</p><figure class="run pc"><div class="plot">
      ${ticks.map((t) => `<span class="tick" style="bottom:${y(t)}%"><em>${short(t)}</em></span>`).join('')}
      ${pts.map((p, i) => `<button aria-label="${esc(p.tip)}" data-tip="${esc(p.tip)}" class="${p.now ? 'now' : ''}" style="left:${i / n * 100}%;width:${100 / n}%">${pair ? bar(p.plan, 'p') : ''}${bar(p.real, p.bad ? 'r bad' : 'r')}</button>`).join('')}
      ${pair ? '' : `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts.map((p, i) => `${((i + .5) / n * 100).toFixed(2)},${(100 - y(p.plan)).toFixed(2)}`).join(' ')}"/></svg>`}</div>
      <div class="ax" aria-hidden="true">${pts.map((p, i) => (p.label ? `<span class="${p.minor ? 'minor' : ''}" style="left:${(i + .5) / n * 100}%">${p.label}</span>` : '')).join('')}</div>
      <div class="key"><span><i style="--k:var(--acc)"></i>Thực tế</span><span><i class="${pair ? '' : 'ln'}" style="--k:var(--plan)"></i>Kế hoạch</span>${pts.some((p) => p.bad) ? '<span><i style="--k:var(--red)"></i>Vượt kế hoạch</span>' : ''}</div>
      <figcaption class="hint">Chỉ hoặc chạm vào một cột để xem số.</figcaption></figure></div>`;
  }

  /** Một chỉ số: giá trị, thanh tiến độ, đánh giá và mốc so sánh */
  const goal = ([name, value, part, verdict, aim, bad]) => `<div class="debt"><div class="row"><span>${esc(name)}</span><b>${value}</b></div>
    ${part == null ? '' : `<div class="bar"><i class="${bad ? 'over' : ''}" style="width:${Math.max(0, Math.min(1, part)) * 100}%"></i></div>`}
    <div class="row hint"><span class="${bad ? 'red' : ''}">${esc(verdict)}</span><span>${aim}</span></div></div>`;

  function renderProgress() {
    const w = data.money, m = data.months[month], days = data.days.filter((d) => d.month === month), fund = data.accounts[1].name, today = data.today;
    const here = dayOf(today), m0 = data.months[here ? here.month : today < data.days[0].date ? 0 : data.months.length - 1], end = data.months[data.months.length - 1], free = data.months.find((x) => x.debtPlan <= 0);
    const ratio = (a, b) => (b > 0 ? a / b : 0);
    // Cả kế hoạch
    const all = add(data.debts, (d) => d.total), left = add(data.debts, (d) => d.left), over = data.debts.filter((d) => d.left <= 0).length;
    const gone = data.days.filter((d) => d.date <= today), wrote = gone.filter((d) => d.spent != null).length, habit = ratio(wrote, gone.length);
    // Kế hoạch còn nợ cuối năm thì giá trị tất toán không có trong số liệu tải về, nên không đoán mục tiêu
    const aim = end.debtPlan <= 0 ? end.savedPlan : null;
    const soon = data.events.filter((e) => e.from && e.to >= today).sort((a, b) => (a.from < b.from ? -1 : 1))[0];
    const whole = [
      ['Tài sản ròng ước tính', `<span class="${w.net < 0 ? 'red' : ''}">${vnd(w.net)}</span>`, null, aim == null ? 'Tiền đang có trừ nợ' : w.net >= aim ? 'Đã đạt mục tiêu năm' : `Còn cách mục tiêu ${vnd(aim - w.net)}`, aim == null ? '' : `Cuối ${esc(end.name)}: ${vnd(aim)}`],
      [`Tích lũy ${fund}`, vnd(w.saved), m0.savedPlan > 0 ? ratio(w.saved, m0.savedPlan) : null, w.saved >= m0.savedPlan ? 'Đúng hoặc nhanh hơn kế hoạch' : `Chậm hơn kế hoạch ${vnd(m0.savedPlan - w.saved)}`, `Cuối ${esc(m0.name)}: ${vnd(m0.savedPlan)}`, w.saved < m0.savedPlan],
      ['Nợ còn lại theo sổ trả nợ', vnd(left), 1 - ratio(left, all), `Đã giảm ${pct(1 - ratio(left, all))} tổng nợ`, `Tổng ${vnd(all)}`],
      ['Khoản nợ đã xong', `${over}/${data.debts.length}`, ratio(over, data.debts.length), over === data.debts.length ? 'Hết nợ' : `Còn ${data.debts.length - over} khoản`, free ? `Dự kiến hết nợ ${esc(free.name)}` : 'Chưa hết nợ trong 2027'],
      ['Kỷ luật ghi chép', `${wrote}/${gone.length} ngày`, habit, !gone.length ? 'Chưa bắt đầu' : habit >= .9 ? 'Rất tốt' : habit >= .6 ? 'Khá, cố gắng ghi đều' : 'Cần ghi đều hơn', `Từ ${dm(data.days[0].date)}`],
      soon ? [soon.from < today ? 'Sự kiện đang diễn ra' : 'Sự kiện sắp tới', esc(soon.name), null, String(soon.verdict || ''), `${dm(soon.from)}, dự tính ${vnd(soon.plan)}`] : ['Sự kiện sắp tới', 'Không có', null, '', ''],
    ];
    // Tháng đang xem
    const ahead = days[0].date > today, upto = days.filter((d) => d.date <= today), living = m.living || 0, event = m.event || 0, got = m.income || 0;
    const pace = add(upto, (d) => d.budget + potOf(d)), keep = ratio(add(days, toFund), got), logged = days.filter((d) => d.spent != null), bad = logged.filter((d) => d.diff < 0).length;
    const monthly = [
      ['Thu nhập', vnd(got), ratio(got, m.incomePlan), ahead ? 'Chưa tới' : got >= m.incomePlan ? 'Đủ như dự kiến' : 'Chưa nhận đủ', `Dự kiến ${vnd(m.incomePlan)}`],
      ['Chi sinh hoạt, gồm ví tháng', vnd(living), ratio(living, m.livingPlan), ahead ? 'Chưa tới' : living <= pace ? 'Trong ngân sách' : `Vượt nhịp chi ${vnd(living - pace)}`, `Ngân sách ${vnd(m.livingPlan)}`, living > pace],
      ['Chi sự kiện', vnd(event), m.eventPlan > 0 || event ? (m.eventPlan > 0 ? event / m.eventPlan : 1) : null, event > m.eventPlan ? `Vượt dự tính ${vnd(event - m.eventPlan)}` : m.eventPlan ? 'Trong dự tính' : 'Không có sự kiện', `Dự tính ${vnd(m.eventPlan)}`, event > m.eventPlan],
      ['Tỷ lệ tích lũy', pct(keep), keep / .2, ahead ? 'Chưa tới' : keep >= .2 ? 'Đạt' : 'Chưa đạt', 'Mục tiêu 20% thu nhập'],
      ['Ngày trong ngân sách', logged.length ? `${logged.length - bad}/${logged.length} ngày` : 'Chưa ghi', logged.length ? 1 - bad / logged.length : null, !logged.length ? (ahead ? 'Chưa tới' : 'Chưa ghi ngày nào') : bad ? `${bad} ngày vượt ngân sách` : 'Không ngày nào vượt', logged.length ? pct(1 - bad / logged.length) : ''],
    ];
    // Biểu đồ
    let plan = 0, real = 0, early = 0, prepaid = 0; // early: tiền sự kiện đã chi trước ngày dự tính
    const byDay = days.map((d, i) => {
      plan += d.budget + d.eventPlan;
      const past = d.date <= today, n = +d.date.slice(8), last = days.length - 1;
      if (past) { real += (d.spent || 0) - total(d.raw.monthly); early += total(d.raw.eventAmt) - d.eventPlan; prepaid = real > plan ? Math.min(early, real - plan) : 0; }
      return { plan, real: past ? real : null, bad: past && real - plan > Math.max(0, early), now: d.date === today, label: i === 0 || i === last || (n % 5 === 0 && i > 1 && i < last - 1) ? n : '', tip: `${dayName(d.date)}: ${past ? `đã chi ${vnd(real)}, ` : ''}ngân sách đến ngày này ${vnd(plan)}` };
    });
    const byMonth = (p, v, limit) => data.months.map((x, i) => ({ plan: x[p], real: x[v], bad: !!limit && x[v] > x[p], now: x === m0, label: esc(x.name.replace(/\/.*/, '')), minor: i % 2 === 1, tip: `${x.name}: ${x[v] == null ? '' : `thực tế ${vnd(x[v])}, `}kế hoạch ${vnd(x[p])}` }));
    const dip = data.months.find((x, i) => i && x.savedPlan < data.months[i - 1].savedPlan);
    // Từng khoản nợ
    const debts = debtsOf();
    const gain = add(debts, (d) => d.gain);
    const COLS = [['Thu nhập', 'incomePlan', 'income'], ['Sinh hoạt', 'livingPlan', 'living', 1], ['Sự kiện', 'eventPlan', 'event', 1], [`Tích lũy ${fund}`, 'savedPlan', 'saved'], ['Nợ còn lại', 'debtPlan', 'debt']];
    const at = document.querySelector('#v-tien-do .wide')?.scrollLeft || 0;
    $('v-tien-do').innerHTML = `<div class="cd head pg"><div><h1>Tiến độ kế hoạch</h1><p class="mute">Kịch bản "${esc(data.scenario.name)}". ${free ? `Dự kiến hết nợ vào ${esc(free.name)}.` : 'Chưa trả hết nợ trong 2027.'}</p></div>
        <div class="pager"><button class="arrow" data-month="${month - 1}" aria-label="Tháng trước" ${month ? '' : 'disabled'}>←</button><b>${esc(m.name)}</b><button class="arrow" data-month="${month + 1}" aria-label="Tháng sau" ${month < data.months.length - 1 ? '' : 'disabled'}>→</button></div></div>
      <div class="g2"><div class="cd"><h2>Cả kế hoạch, đến hôm nay</h2>${whole.map(goal).join('')}</div>
        <div class="cd by-month"><h2>Tháng ${esc(m.name.replace(/^T/, ''))}</h2>${monthly.map(goal).join('')}</div></div>
      <div class="g2">${planChart(`Lũy kế chi trong ${m.name}`, `Cộng dồn từng ngày, gồm sự kiện, không gồm ví tháng.${prepaid > 0 ? ` Cột cao hơn đường vì đã chi trước ${vnd(early)} cho sự kiện.` : ''}`, byDay, 0, 'by-month')}
        ${planChart('Chi sinh hoạt theo tháng', 'Gồm ví tháng, không gồm sự kiện', byMonth('livingPlan', 'living', 1), 1)}
        ${planChart(`Tích lũy ${fund}`, `Số dư cuối mỗi tháng.${dip ? ` ${dip.name} giảm vì rút quỹ ra dùng theo kế hoạch.` : ''}`, byMonth('savedPlan', 'saved'))}
        ${planChart('Nợ còn lại', 'Cuối mỗi tháng, theo sổ trả nợ', byMonth('debtPlan', 'debt'))}</div>
      <div class="cd"><div class="row"><h2>Tiến độ trả từng khoản nợ</h2><b>Đã trả ${pct(1 - ratio(left, all))}</b></div><div class="owes">${debts.map((d) => goal([d.name, vnd(d.left), d.total ? 1 - d.left / d.total : 0, d.status, `${d.paid ? `Đã trả ${vnd(d.paid)} trong` : 'Tổng'} ${vnd(d.total)}${d.periods > 1 ? `, ${d.terms}/${d.periods} kỳ` : ''}${d.gain ? `, bớt lãi ${vnd(d.gain)}` : ''}`])).join('')}</div>
        ${gain ? `<p class="hint" style="margin-top:10px">Tất toán sớm đã bớt được ${vnd(gain)} tiền lãi.</p>` : ''}</div>
      <div class="cd"><h2>Kế hoạch và thực tế theo tháng</h2><div class="wide" tabindex="0" role="region" aria-label="Bảng kế hoạch và thực tế theo tháng"><table><thead><tr><th rowspan="2">Tháng</th>${COLS.map((c) => `<th colspan="2" scope="colgroup">${esc(c[0])}</th>`).join('')}</tr><tr>${COLS.map(() => '<th>Kế hoạch</th><th>Thực tế</th>').join('')}</tr></thead>
        <tbody>${data.months.map((x) => `<tr class="${x === m ? 'on' : ''}"><th scope="row">${esc(x.name)}</th>${COLS.map(([, p, v, cap]) => `<td>${num(x[p])}</td><td class="${cap && x[v] > x[p] ? 'red' : ''}">${x[v] == null ? '' : num(x[v])}</td>`).join('')}</tr>`).join('')}</tbody></table></div><p class="hint" style="margin-top:10px">Ô trống là tháng chưa tới.</p></div>`;
    document.querySelector('#v-tien-do .wide').scrollLeft = at;
    $('v-tien-do').querySelectorAll('.run').forEach((f) => chartTips(f.querySelector('.plot'), f.querySelector('figcaption')));
  }

  /* ---------- Tổng quan ---------- */
  /** Số tiền viết gọn: 1,5 tr hoặc 250k */
  const tr = (n, d = 1) => (Math.abs(n) < 1e6 && d < 2 ? (Math.round(n / 1e3) ? short(n) : '0đ') : (n < 0 ? '−' : '') + (Math.abs(n) / 1e6).toLocaleString('vi-VN', { maximumFractionDigits: d }) + '\u00a0tr');
  const share = (a, b) => { const p = b > 0 ? a / b * 100 : 0; return (p && p < 10 ? p.toLocaleString('vi-VN', { maximumFractionDigits: 1 }) : Math.round(p)) + '%'; };
  // Màu theo khoản, không theo thứ hạng, để một khoản luôn giữ một màu
  const OWE = ['s3', 's2', 's4', 's5', 's1', 's6', 'gray'].map((c) => `var(--${c})`);

  /** Một cung tròn trong khung 200 × 200; from và len là phần của vòng */
  const arc = (r, w, color, from, len, tip, cap = 'butt') => { const k = 2 * Math.PI * r, on = `${Math.max(len * k, .01).toFixed(2)} ${k.toFixed(2)}`; return `<circle class="arc" cx="100" cy="100" r="${r}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="${cap}" stroke-dasharray="${on}" stroke-dashoffset="${(-from * k).toFixed(2)}" transform="rotate(-90 100 100)"${tip ? ` data-tip="${esc(tip)}"` : ''}/>`; };
  const dial = (body, label, mid = '', cls = '') => `<div class="dn ${cls}"><svg viewBox="0 0 200 200" role="img" aria-label="${esc(label)}">${body}</svg><div>${mid}</div></div>`;
  const track = (r, w, color = 'var(--soft)') => `<circle cx="100" cy="100" r="${r}" fill="none" stroke="${color}" stroke-width="${w}"/>`;

  function pie(parts, label, unit) {
    const sum = add(parts, (x) => x.value), w = 27, r = 100 - w / 2, gap = parts.length > 1 ? 2.6 / (2 * Math.PI * r) : 0;
    let from = 0;
    const body = parts.map((x) => { const p = x.value / sum, s = arc(r, w, x.color, from + gap / 2, Math.max(p - gap, .004), `${x.name}: ${vnd(x.value)}, ${share(x.value, sum)}`); from += p; return s; }).join('');
    return `<div class="pie">${dial(body || track(r, w), `${label}: ${parts.map((x) => `${x.name} ${share(x.value, sum)}`).join(', ') || 'chưa có'}`, `<b>${tr(sum)}</b><span class="hint">${esc(unit)}</span>`)}
      <ul class="lg">${parts.map((x) => `<li><i style="--k:${x.color}"></i><span>${esc(x.name)}${[x.sub || []].flat().map((s) => `<small>${esc(s)}</small>`).join('')}</span><b>${tr(x.value)}</b><em>${share(x.value, sum)}</em></li>`).join('')}</ul></div>`;
  }

  /** Từng khoản nợ, thêm số kỳ đã trả và lãi bớt được khi tất toán sớm */
  function debtsOf() {
    return data.debts.map((d, i) => {
      const off = paidFor(data.days, (t) => t === 'Tất toán ' + d.name), terms = d.monthly ? Math.min(d.periods, Math.round((d.paid - off) / d.monthly)) : 0;
      return { ...d, terms, gain: off > 0 ? Math.max(0, (d.periods - terms) * d.monthly - off) : 0, color: OWE[i % OWE.length] };
    });
  }

  function spentParts(days, all) {
    const events = data.events.map((e) => [e.name, add(days, (d) => (d.raw.eventName === e.name ? total(d.raw.eventAmt) : 0))]).filter((x) => x[1]).sort((a, b) => b[1] - a[1]);
    // Tính cả kế hoạch thì khoản quẹt Momo đã nằm trong tiền chi, trả lại Momo không phải là chi thêm
    const again = all ? Math.min(paidFor(days, (t) => t === MOMO), add(days, (d) => total(d.raw.momo))) : 0;
    return [
      { name: 'Tiền trọ', value: paidFor(days, (t) => t === RENT), color: 'var(--s4)' },
      { name: 'Trả nợ', value: paidFor(days, (t) => t !== RENT) - again, color: 'var(--s3)', sub: again ? 'Không tính lại khoản đã quẹt Momo' : '' },
      { name: 'Sự kiện', value: add(days, (d) => total(d.raw.eventAmt)), color: 'var(--s2)', sub: events.slice(0, 3).map(([n, v]) => `${n}: ${tr(v)}`) },
      { name: 'Ví tháng', value: add(days, (d) => total(d.raw.monthly)), color: 'var(--s5)' },
      { name: 'Sinh hoạt hằng ngày', value: add(days, livingOf), color: 'var(--s6)' },
    ].filter((x) => x.value > 0);
  }

  /** Các việc cần để ý, gấp nhất đứng trước: [mức, tiêu đề, giải thích, trang để xử lý] */
  function alertsOf(path, days, m) {
    const w = data.money, today = data.today, out = { gap: [], chuy: [], nhac: [] }, put = (lv, ...x) => out[lv].push([lv, ...x]);
    const upto = days.filter((d) => d.date <= today), late = upto.filter((d) => d.date < today && debtDue(d) > 0), next = data.days.find((d) => d.date >= today && debtDue(d) > 0);
    for (const d of late) put('gap', `Chưa thấy ghi trả nợ ngày ${dm(d.date)}`, `Còn ${vnd(debtDue(d))}. Nếu đã trả rồi thì ghi vào sổ.`, 'ngay');
    if (w.spare < 0) put('gap', `Cuối tháng này sẽ thiếu ${vnd(-w.spare)}`, `Ví có ${vnd(w.wallet)}, còn phải trả ${vnd(w.fixedLeft)}${next && next.month > monthNow() ? ` gồm cả kỳ nợ ${dm(next.date)}` : ''}, sinh hoạt và sự kiện còn ${vnd(w.livingLeft + w.eventLeft)}.`, 'tien');
    if (path?.first && path.points.length > 1) put('gap', `Ví sẽ âm ${gapText(path.gaps)}`, `Thấp nhất ${vnd(path.low.value)} vào ${dm(path.low.date)}. Thử các cách bù ở phần dự báo bên dưới.`, '');
    if (m.event > m.eventPlan) {
      const e = data.events.filter((x) => x.spent > x.plan && x.from >= days[0].date && x.from <= days[days.length - 1].date).sort((a, b) => b.spent - b.plan - a.spent + a.plan)[0];
      put('chuy', `Sự kiện vượt ${vnd(m.event - m.eventPlan)}`, e ? `${e.name} đã chi ${vnd(e.spent)}, dự tính ${vnd(e.plan)}.` : `Đã chi ${vnd(m.event)}, dự tính ${vnd(m.eventPlan)}.`, 'su-kien');
    }
    const pace = add(upto, (d) => d.budget + potOf(d));
    if (m.living > pace && upto.length) put('chuy', `Sinh hoạt vượt nhịp chi ${vnd(m.living - pace)}`, `Đã chi ${vnd(m.living)}, đến hôm nay chỉ nên ở mức ${vnd(pace)}.`, 'tien-do');
    const later = add(days, (d) => total(d.raw.momo));
    if (later) put('chuy', `Quẹt Momo trả sau ${vnd(later)}`, `Trong ${m.name}, cộng vào nợ và phải trả hết ở kỳ tới.`, 'tien');
    for (const a of data.accounts) if (a.actual != null && a.actual !== a.balance) put('nhac', `Nhập lại số dư ${a.name}`, `Số thực tế đang ghi ${vnd(a.actual)}, lệch sổ ${vnd(Math.abs(a.actual - a.balance))}.`, 'tien');
    const blank = upto.filter((d) => d.date < today && d.spent == null);
    if (blank.length) put('nhac', `${blank.length} ngày chưa ghi sổ`, `${blank.slice(0, 5).map((d) => dm(d.date)).join(', ')}${blank.length > 5 ? '…' : ''}. Ngày không tiêu gì thì nhập 0.`, 'lich');
    const lent = lentOut();
    if (lent) put('nhac', `Cho mượn ${vnd(lent)} chưa thấy trả`, 'Khi nhận lại, ghi Thu, loại Thu hồi tiền cho mượn.', 'ngay');
    return [...out.gap, ...out.chuy, ...out.nhac];
  }
  /** Tiền cho mượn đọc theo tên món trong nhật ký, trừ phần đã nhận lại */
  const lentOut = () => Math.max(0, sumOf((data.items || []).filter((x) => x.kind === 'Chi' && /cho\s.*mượn/i.test(x.name))) - sumOf((data.items || []).filter((x) => x.kind === 'Thu' && (x.cat === 'Thu hồi tiền cho mượn' || /mượn/i.test(x.name)))));
  const LEVEL = { gap: 'Gấp', chuy: 'Chú ý', nhac: 'Nhắc' };
  const sign = (lv) => `<svg class="ic" viewBox="0 0 22 22" aria-hidden="true">${{ gap: '<path d="M11 3 20 18.5H2z"/><path d="M11 9v4M11 15.8v.1"/>', chuy: '<circle cx="11" cy="11" r="8.5"/><path d="M11 6.8v5M11 15v.1"/>', nhac: '<circle cx="11" cy="11" r="8.5"/><path d="M11 6.5V11l3 2"/>', ok: '<circle cx="11" cy="11" r="8.5"/><path d="m7.5 11.3 2.5 2.4 4.6-5"/>' }[lv]}</svg>`;

  function alertBox(list, open) {
    if (!list.length) return `<div class="cd alerts ok">${sign('ok')}<p><b>Không có cảnh báo nào.</b> Mọi thứ đang theo kế hoạch.</p></div>`;
    const say = ([lv, title, text]) => `${sign(lv)}<span><b>${esc(title)}</b><small>${esc(text)}</small></span>`;
    const row = (x) => (x[3] ? `<a class="al ${x[0]}" href="#${x[3]}">${say(x)}<em>${LEVEL[x[0]]}</em></a>` : `<button class="al ${x[0]}" data-jump="fc">${say(x)}<em>${LEVEL[x[0]]}</em></button>`);
    return `<details class="cd alerts ${list[0][0]}" ${open ? 'open' : ''}><summary>${say(list[0])}<h2>${list.length} việc cần để ý</h2><i class="more">${list.length > 1 ? `Xem cả ${list.length} cảnh báo` : 'Xem'}</i><i class="less">Thu gọn</i></summary><div>${list.map(row).join('')}</div></details>`;
  }

  const bullet = ([name, value, plan, cap]) => {
    const top = Math.max(value, plan, 1) * 1.08, over = cap && value > plan;
    return `<div class="bt"><div class="row"><span>${esc(name)}</span><span><b>${vnd(value)}</b></span></div><div class="bullet"><i class="${over ? 'over' : ''}" style="width:${value / top * 100}%"></i><u style="left:${plan / top * 100}%"></u></div>
      <div class="row hint"><span class="${over ? 'red' : ''}">${over ? `Vượt ${vnd(value - plan)}` : value >= plan ? 'Đủ như kế hoạch' : `${share(value, plan)} kế hoạch`}</span><span>Kế hoạch ${vnd(plan)}</span></div></div>`;
  };

  /** Bốn vòng lồng nhau, vòng nào càng đầy càng tốt */
  function goalRings(days, owed) {
    const w = data.money, logged = days.filter((d) => d.spent != null), bad = logged.filter((d) => d.diff < 0), gone = days.filter((d) => d.date <= data.today);
    const all = add(owed, (d) => d.total), left = add(owed, (d) => d.left), next = data.days.find((d) => d.date >= days[0].date && debtDue(d) > 0), need = next ? debtDue(next) : 0;
    const list = [
      need && [`Đủ tiền cho kỳ nợ ${dm(next.date)}`, w.wallet / need, share(Math.min(w.wallet, need), need), `Ví có ${tr(w.wallet, 2)}, cần ${tr(need, 2)}`, 's1'],
      ['Ngày trong ngân sách', logged.length ? 1 - bad.length / logged.length : 0, logged.length ? `${logged.length - bad.length}/${logged.length}` : 'Chưa có', !logged.length ? 'Tháng này chưa ghi ngày nào' : bad.length ? `Vượt ngày ${bad.slice(-3).map((d) => dm(d.date)).join(', ')}` : 'Chưa vượt ngày nào', 's4'],
      ['Ngày có ghi sổ', gone.length ? gone.filter((d) => d.spent != null).length / gone.length : 0, `${gone.filter((d) => d.spent != null).length}/${gone.length}`, gone.every((d) => d.spent != null) ? 'Chưa bỏ ngày nào' : 'Ngày không tiêu gì thì nhập 0', 's2'],
      ['Nợ đã trả', all ? 1 - left / all : 1, share(all - left, all), left <= 0 ? 'Đã hết nợ' : need ? `Trả xong kỳ ${dm(next.date)} sẽ là ${share(all - left + need, all)}` : `Còn ${tr(left)}`, 's3'],
    ].filter(Boolean);
    const body = list.map(([name, p, text, , c], i) => { const r = 89 - i * 21; return track(r, 16, `color-mix(in srgb,var(--${c}) 17%,var(--card))`) + (p > 0 ? arc(r, 16, `var(--${c})`, 0, Math.min(p, .9999), `${name}: ${text}`, p > .08 ? 'round' : 'butt') : ''); }).join('');
    return `<div class="goals">${dial(body, list.map((x) => `${x[0]} ${x[2]}`).join(', '))}<ul>${list.map((x) => `<li><i style="--k:var(--${x[4]})"></i><span>${esc(x[0])}<small>${esc(x[3])}</small></span><b>${x[2]}</b></li>`).join('')}</ul></div>`;
  }

  /** Mỗi khoản nợ một vòng, mỗi nấc là một kỳ */
  function termRing(d) {
    const n = Math.max(1, d.periods), done = d.left <= 0 ? n : d.terms, r = 90, w = 19, gap = n > 1 ? Math.min(3.4 / (2 * Math.PI * r), .3 / n) : 0;
    const tip = `${d.name}: ${d.left <= 0 ? 'đã trả xong' : `đã trả ${done}/${n} kỳ, ${vnd(d.monthly)} mỗi kỳ`}`;
    const body = Array.from({ length: n }, (_, i) => arc(r, w, i < done ? 'var(--ok)' : `color-mix(in srgb,${d.color} 42%,var(--card))`, i / n + gap / 2, 1 / n - gap, tip)).join('');
    return `<li>${dial(body, tip, `<b>${d.left <= 0 ? 'Xong' : `${done}/${n}`}</b>`)}<span>${esc(d.name)}<b>${d.left <= 0 ? '0đ' : tr(d.left)}</b>${d.left > 0 ? `<small>${tr(d.monthly)} mỗi kỳ</small>` : ''}</span></li>`;
  }

  /**
   * Nợ còn lại cuối mỗi tháng tách theo từng khoản. Sheet chỉ cho tổng theo tháng, nên trả dần từng kỳ rồi so với tổng:
   * phần chênh phải đúng bằng số còn lại của một hay vài khoản được tất toán. Không khớp thì trả về null, biểu đồ chỉ vẽ tổng.
   */
  function debtByMonth(from) {
    const walk = (left, k) => {
      const out = [];
      for (; k < data.months.length; k++) {
        left = left.map((v, i) => Math.max(0, v - data.debts[i].monthly));
        const extra = add(left, (v) => v) - data.months[k].debtPlan, near = (n) => Math.abs(n) <= 5e3;
        if (!near(extra)) {
          let hit = 0;
          for (let set = 1; set < 1 << left.length && !hit; set++) if (near(left.reduce((a, v, i) => a + (set >> i & 1 ? v : 0), 0) - extra)) hit = set;
          if (!hit) return null;
          left = left.map((v, i) => (hit >> i & 1 ? 0 : v));
        }
        out.push(left);
      }
      return out;
    };
    return walk(data.debts.map((d) => d.total), 0)?.slice(from) || walk(data.debts.map((d) => d.left), from);
  }

  function debtChart(owed, k, free) {
    const parts = debtByMonth(k), left = add(owed, (d) => d.left), cols = [{ label: 'Nay', name: 'Hôm nay', sum: left, by: owed.map((d) => d.left) }, ...data.months.slice(k).map((x, i) => ({ label: esc(x.name.replace(/\/.*/, '')), name: 'Cuối ' + x.name, sum: x.debtPlan, by: parts?.[i], free: x === free }))];
    const { top, ticks } = scale(Math.max(...cols.map((c) => c.sum))), n = cols.length, used = owed.filter((d, i) => d.left > 0 || cols.some((c) => c.by?.[i] > 0));
    return `<figure class="run pc stk owing"><div class="plot">${ticks.map((t) => `<span class="tick" style="bottom:${t / top * 100}%"><em>${t ? tr(t) : 0}</em></span>`).join('')}
      ${cols.map((c, i) => { const by = c.by && (i || parts) ? c.by.map((v, j) => [v, owed[j].color, owed[j].name]).filter((x) => x[0] > 0) : c.sum > 0 ? [[c.sum, 'var(--acc)']] : [], tip = `${c.name}: ${c.sum > 0 ? `còn nợ ${vnd(c.sum)}${by.length > 1 ? `, gồm ${by.map((x) => `${x[2]} ${tr(x[0])}`).join(', ')}` : ''}` : 'hết nợ'}`; return `<button aria-label="${esc(tip)}" data-tip="${esc(tip)}" style="left:${i / n * 100}%;width:${100 / n}%">${by.map((x) => `<s class="bit" style="height:${x[0] / top * 100}%;background:${x[1]}"></s>`).join('')}${!i ? `<em>${tr(c.sum)}</em>` : c.free ? '<em>Hết nợ</em>' : ''}</button>`; }).join('')}</div>
      <div class="ax" aria-hidden="true">${cols.map((c, i) => `<span class="${i % 2 ? 'minor' : ''}" style="left:${(i + .5) / n * 100}%">${c.label}</span>`).join('')}</div>
      ${parts ? `<div class="key">${used.map((d) => `<span><i style="--k:${d.color}"></i>${esc(d.name)}</span>`).join('')}</div>` : ''}<figcaption class="hint">Chỉ hoặc chạm vào một cột để xem số.</figcaption></figure>`;
  }

  /* Phần "Thử thay đổi": chỉ tính trên màn hình, không ghi vào sheet */
  const trial = { on: {}, n: {} };
  function trialOptions(base) {
    const round = (n, step) => Math.max(step, Math.round(n / step) * step), later = base.days.slice(1), pays = base.incomes, soon = base.first || later.find((d) => d.alloc[2] || d.alloc[1])?.date || later[0]?.date, lent = lentOut(), list = [];
    const put = (id, name, sub, range) => { if (range) trial.n[id] = Math.min(range.max, Math.max(range.min, trial.n[id] ?? range.start)); list.push({ id, name, sub: typeof sub === 'function' ? sub(trial.n[id]) : sub, range }); };
    if (!later.length) return list;
    if (base.rents.length) put('rent', `Dời tiền trọ sang ${base.rents.map((x) => dm(x[1])).join(', ')}`, `Thay vì ${base.rents.map((x) => dm(x[0])).join(', ')}, cần hỏi chủ nhà`);
    // Thiếu trước kỳ lương gần nhất thì ứng từ kỳ đó; nếu không thì ứng thêm ở kỳ lương nhỏ, trừ vào kỳ lớn ngay sau
    const at = pays.findIndex((x, i) => pays[i + 1] && x.n < pays[i + 1].n), adv = pays[0] && base.first < pays[0].date ? { to: base.first, back: pays[0] } : at >= 0 && (!base.first || pays[at].date <= base.low.date) ? { to: pays[at].date, back: pays[at + 1] } : null;
    if (adv) put('adv', `Ứng thêm lương ngày ${dm(adv.to)}`, (n) => `Lương ${dm(adv.back.date)} sẽ còn ${tr(adv.back.n - n)}`, { min: 5e5, max: round(adv.back.n, 5e5), step: 5e5, start: round(Math.min(2e6, adv.back.n / 2), 5e5) });
    const mean = add(later, (d) => d.budget) / later.length, most = Math.max(...later.map((d) => d.budget));
    if (mean > 25e3) put('day', 'Tiêu ít hơn mỗi ngày', (n) => `Tối đa ${vnd(n)}, kế hoạch trung bình ${vnd(round(mean, 1e3))}`, { min: 2e4, max: round(most, 5e3), step: 5e3, start: round(mean * .85, 5e3) });
    const pot = later.find((d) => d.month > base.days[0].month && potOf(d));
    if (pot) put('pot', `Nạp ví tháng ít hơn ngày ${dm(pot.date)}`, (n) => `${vnd(n)}, kế hoạch là ${vnd(potOf(pot))}`, { min: 0, max: potOf(pot), step: 5e4, start: round(potOf(pot) * .3, 5e4) });
    if (soon) put('extra', 'Có thêm một khoản', (n) => `${vnd(n)} trước ngày ${dm(soon)}${lent ? ', như tiền bạn trả lại' : ''}`, { min: 1e5, max: 5e6, step: 1e5, start: lent ? round(lent, 1e5) : 5e5 });
    trial.make = () => { const { on, n } = trial, has = (id) => on[id] && list.some((x) => x.id === id); return { rent: has('rent'), day: has('day') ? n.day : 0, pot: has('pot') ? n.pot : undefined, adv: has('adv') ? { n: n.adv, to: adv.to, back: adv.back.date } : null, extra: has('extra') ? { n: n.extra, to: soon } : null }; };
    return list;
  }

  function forecast() {
    const base = walletPath();
    if (!base || base.points.length < 2) return null;
    const list = trialOptions(base), now = walletPath(trial.make?.()), active = list.some((x) => trial.on[x.id]), n = now.points.length, all = [...base.points, ...now.points].map((p) => p.value);
    const { ticks: steps } = scale((Math.max(0, ...all) - Math.min(0, ...all)) * .8), step = steps[1], hi = Math.ceil(Math.max(0, ...all) / step) * step, lo = Math.floor(Math.min(0, ...all) / step) * step || 0;
    const W = 600, H = 240, y = (v) => (hi - v) / (hi - lo || 1) * H, zero = y(0), x = (i) => (i / n * W).toFixed(1);
    const line = (q) => `M0 ${y(q.points[0].value).toFixed(1)}` + q.points.map((p, i) => `V${y(p.value).toFixed(1)}H${x(i + 1)}`).join(''), area = line(now) + `V${zero.toFixed(1)}H0Z`;
    const half = (id, top, h, c) => `<clipPath id="${id}"><rect x="0" y="${top}" width="${W}" height="${h}"/></clipPath><g clip-path="url(#${id})"><path d="${area}" fill="${c}" opacity=".17"/><path d="${line(now)}" fill="none" stroke="${c}" stroke-width="2.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></g>`;
    const at = now.points.findIndex((p) => p.date === now.low.date), side = (at + .5) / n, up = active && now.low.value > base.low.value; // đường cũ nằm dưới thì để chữ lên trên
    // Trục ngang chỉ ghi hôm nay, ngày cuối và các ngày có khoản lớn, chừa chỗ để chữ không chồng nhau
    const marks = [], big = now.points.map((p, i) => [i, Math.max(0, ...p.parts.map((z) => (z[2] ? Math.abs(z[0]) : 0)))]).filter((z) => z[1] >= 5e5).sort((p, q) => q[1] - p[1]).map((z) => z[0]);
    for (const i of [0, ...big, n - 1]) { const near = Math.min(9, ...marks.map((z) => Math.abs(z.i - i) / n)); if (near * 100 >= 5.5) marks.push({ i, minor: near * 100 < 13 }); }
    const tip = (p, i) => `${dayName(p.date)}: còn ${vnd(p.value)}, ${turn(p.diff)} so với ${i ? 'hôm trước' : 'hiện giờ'}. ${upper(p.parts.map(([v, why, , more]) => `${why} ${signed(v)}${more ? ` (${more})` : ''}`).join('; ')) || NONE}`;
    const card = (p, i) => `<b>${dayName(p.date)}: còn ${vnd(p.value)}</b><span class="${p.diff < 0 ? 'red' : 'ok'}">${upper(turn(p.diff))} so với ${i ? 'hôm trước' : 'hiện giờ'}</span><ul>${p.parts.map(([v, why, , more]) => `<li><span>${esc(upper(why))}${more ? `<small>${esc(more)}</small>` : ''}</span><b>${signed(v)}</b></li>`).join('') || `<li><span>${NONE}</span></li>`}</ul>`;
    const drop = now.points.reduce((a, p, i, all) => (p.diff < all[a].diff ? i : a), 0);
    return { list, now, base, active, tips: now.points.map(tip), cards: now.points.map(card), why: whyList(now, active), chart: `<figure class="run pc fcp"><div class="plot" tabindex="0" role="slider" aria-label="Ngày trong dự báo" aria-valuemin="1" aria-valuemax="${n}" aria-valuenow="1" aria-valuetext="${esc(tip(now.points[0], 0))}">
        ${Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, i) => lo + i * step).map((t) => `<span class="tick ${Math.round(t) ? '' : 'zero'}" style="bottom:${(t - lo) / (hi - lo || 1) * 100}%"><em>${Math.round(t) ? tr(t) : 0}</em></span>`).join('')}
        <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${active ? `<path d="${line(base)}" fill="none" stroke="var(--mute)" stroke-width="1.5" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>` : ''}${half('fc-up', 0, zero, 'var(--s1)')}${half('fc-down', zero, H - zero, 'var(--red)')}</svg>
        ${now.points.map((p, i) => (p.parts.some((z) => z[2]) ? `<span class="spot ${p.diff < 0 ? 'down' : ''}" style="left:${(i + .5) / n * 100}%;top:${y(p.value) / H * 100}%"></span>` : '')).join('')}<span class="cur" hidden></span><i class="${now.low.value < 0 ? 'bad' : ''}" style="left:${side * 100}%;top:${y(now.low.value) / H * 100}%"></i>
        <b class="low ${up ? 'up' : ''}" style="${side > .5 ? `right:${Math.max(0, (1 - side) * 100 - (up ? 0 : 8))}%` : `left:${Math.max(0, side * 100 - (up ? 0 : 8))}%`};top:${y(now.low.value) / H * 100}%">${tr(now.low.value, 2)}, ${dm(now.low.date)}</b></div>
        <div class="ax" aria-hidden="true">${marks.map((z) => `<span class="${z.minor ? 'minor' : ''}" style="left:${(z.i + .5) / n * 100}%">${dm(now.points[z.i].date)}</span>`).join('')}</div>
        <div class="key"><span><i style="--k:var(--s1)"></i>Ví còn tiền</span>${now.first ? '<span><i style="--k:var(--red)"></i>Ví âm</span>' : ''}${active ? '<span><i class="ln dash"></i>Khi chưa đổi gì</span>' : ''}<span><i class="pt"></i>Có khoản lớn hoặc khoản riêng</span></div>
        <figcaption class="hint">Kéo ngang trên biểu đồ để xem vì sao ví tăng, giảm từng ngày.${now.points[drop].diff < 0 ? ` Ngày giảm nhiều nhất:<br>${card(now.points[drop], drop)}` : ''}</figcaption></figure>` };
  }

  const upper = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  const NONE = 'Không có khoản nào'; // ngày đã tiêu hết ngân sách và không có khoản riêng
  const turn = (n) => (Math.round(n) ? `${n < 0 ? 'giảm' : 'tăng'} ${vnd(Math.abs(n))}` : 'không đổi');
  /** Mỗi ngày có khoản riêng là một dòng; các ngày liền nhau chỉ có khoản hằng ngày giống nhau thì gộp lại. Cộng các dòng ra đúng số cuối. */
  function whyList(path, active) {
    const rows = [];
    path.points.forEach((p, i) => {
      const key = p.parts.some((x) => x[2]) ? '' : p.parts.map((x) => x[1]).sort().join('|') || '-', last = rows[rows.length - 1];
      if (!key || last?.key !== key) { rows.push({ key, from: i, to: i, a: p.date, b: p.date, diff: p.diff, value: p.value, parts: p.parts.map((x) => [...x]) }); return; }
      Object.assign(last, { to: i, b: p.date, diff: last.diff + p.diff, value: p.value });
      for (const x of p.parts) last.parts.find((z) => z[1] === x[1])[0] += x[0];
    });
    const amount = (n) => (n > 0 ? '+' : '') + tr(n, Math.abs(n) < 1e6 ? 1 : 2);
    return `<p class="hint">Bắt đầu từ ${vnd(data.money.wallet)} đang có trong ví${active ? ', đã tính các thay đổi đang thử' : ''}.</p>
      <ul class="why">${rows.map((r) => `<li data-from="${r.from}" data-to="${r.to}"><span class="when">${r.a === r.b ? dm(r.a) : `${r.a.slice(5, 7) === r.b.slice(5, 7) ? +r.a.slice(8) : dm(r.a)}–${dm(r.b)}`}</span>
        <span>${r.parts.length ? esc(upper(r.parts.map((x) => x[1] + (r.parts.length > 1 ? ' ' + amount(x[0]) : '')).join(', '))) : NONE}${r.parts.filter((x) => x[3]).map((x) => `<small>${esc(x[3])}</small>`).join('')}</span>
        <b class="${r.diff < 0 ? 'red' : 'ok'}">${amount(r.diff)}</b><span class="left ${r.value < 0 ? 'red' : ''}">còn ${tr(r.value, Math.abs(r.value) < 1e6 ? 1 : 2)}</span></li>`).join('')}</ul>`;
  }

  function drawForecast(first) {
    const box = $('fc'), old = [...box.querySelectorAll('.fcp path')].map((p) => p.getAttribute('d')), f = forecast();
    if (!f) { box.hidden = true; return; }
    const { now, base } = f, less = now.low.value - base.low.value;
    box.querySelector('.say').innerHTML = `<div><p class="mute">Ví thấp nhất từ nay đến ${dm(now.end)}</p><p class="big ${now.low.value < 0 ? 'red' : ''}">${tr(now.low.value, 2)}</p>
      <p>${now.first ? `Ngày ${dm(now.low.date)}. Ví âm ${gapText(now.gaps)}.` : `Ngày ${dm(now.low.date)}, ví không bị âm.`}${f.active && Math.round(less) ? ` <b>${less > 0 ? 'Cao hơn' : 'Thấp hơn'} ${tr(Math.abs(less), 2)}</b> so với khi chưa đổi gì.` : ''}</p></div>`;
    box.querySelector('.chart').innerHTML = f.chart;
    if (first) box.querySelector('.try').innerHTML = f.list.map((x) => `<div class="tg"><label><span>${esc(x.name)}<small data-sub="${x.id}"></small></span><input type="checkbox" role="switch" data-try="${x.id}" ${trial.on[x.id] ? 'checked' : ''}></label>${x.range ? `<input type="range" data-amt="${x.id}" min="${x.range.min}" max="${x.range.max}" step="${x.range.step}" value="${trial.n[x.id]}" aria-label="${esc(x.name)}: số tiền">` : ''}</div>`).join('');
    for (const x of f.list) { const s = box.querySelector(`[data-sub="${x.id}"]`), r = box.querySelector(`[data-amt="${x.id}"]`); s.textContent = x.sub; if (r) { r.hidden = !trial.on[x.id]; r.setAttribute('aria-valuetext', vnd(trial.n[x.id])); } }
    const paths = [...box.querySelectorAll('.fcp path')].slice(-4);
    if (!first) old.slice(-4).forEach((d, i) => { if (paths[i] && d !== paths[i].getAttribute('d')) move(paths[i], { d: [`path("${d}")`, `path("${paths[i].getAttribute('d')}")`] }, 320); });
    box.querySelector('.whys').innerHTML = f.why;
    const rows = [...box.querySelectorAll('.why li')];
    scrub(box.querySelector('.fcp'), f.tips, f.cards, (i) => rows.forEach((r) => r.classList.toggle('on', i >= +r.dataset.from && i <= +r.dataset.to)));
  }

  /** Kéo ngang, chỉ chuột hoặc dùng phím mũi tên để xem từng ngày. cards: bản trình bày đẹp hơn của tips (HTML đã làm sạch). */
  function scrub(fig, tips, cards, seen = () => {}) {
    const plot = fig.querySelector('.plot'), cur = fig.querySelector('.cur'), cap = fig.querySelector('figcaption'), rest0 = cap.innerHTML, n = tips.length;
    let at = -1;
    const show = (i) => { at = Math.max(0, Math.min(n - 1, i)); cur.hidden = false; cur.style.left = at / n * 100 + '%'; cur.style.width = 100 / n + '%'; if (cards) cap.innerHTML = cards[at]; else cap.textContent = tips[at]; seen(at); plot.setAttribute('aria-valuenow', at + 1); plot.setAttribute('aria-valuetext', tips[at]); };
    const hide = () => { at = -1; cur.hidden = true; cap.innerHTML = rest0; seen(-1); };
    plot.onpointermove = plot.onpointerdown = (e) => { const b = plot.getBoundingClientRect(); show(Math.floor((e.clientX - b.left) / b.width * n)); };
    plot.onpointerleave = (e) => { if (e.pointerType === 'mouse') hide(); };
    plot.onfocus = () => { if (at < 0 && plot.matches(':focus-visible')) show(0); }; plot.onblur = hide;
    plot.onkeydown = (e) => { const to = { ArrowLeft: at - 1, ArrowDown: at - 1, ArrowRight: at + 1, ArrowUp: at + 1, Home: 0, End: n - 1 }[e.key]; if (to != null) { e.preventDefault(); show(to); } };
  }

  /* ---------- Điểm tài chính và kế hoạch sắp tới ---------- */
  const clamp = (x, lo = 0) => Math.max(lo, Math.min(1, x || 0));
  /** Giá tất toán khi còn n kỳ: giá trị hiện tại của các kỳ còn lại, như cách tính trong sheet */
  const payoff = (d, n) => (d.rate > 0 ? d.monthly * (1 - (1 + d.rate) ** -n) / d.rate : d.monthly * n);

  /**
   * Bảy tiêu chí, tổng 10 điểm: [tên, điểm tối đa, điểm, đang ở đâu, khi nào đủ điểm].
   * Hôm nay và các tháng tới dùng chung một cách chấm nên so được với nhau.
   */
  function scoreOf(x) {
    const must = x.living + x.rent + x.due, over = x.pay - must, net = Math.max(0, x.owe - x.cash), months = (n) => n.toLocaleString('vi-VN', { maximumFractionDigits: 1 });
    return [
      ['Tiền mặt ngắn hạn', 2.5, clamp(x.low / must), x.low < 0 ? `Sẽ thiếu ${tr(-x.low)}` : `Lúc ít nhất còn ${tr(x.low)}`, `Đủ điểm: ${tr(must)}, một tháng chi bắt buộc`],
      ['Gánh nặng trả góp', 2, clamp(1 - x.due / (x.pay * .55)), x.due ? `${tr(x.due)} mỗi tháng, ${share(x.due, x.pay)} lương` : 'Không còn kỳ nào', 'Đủ điểm: không còn trả góp'],
      ['Nợ so với tiền đang có', 1.5, clamp(1 - net / (x.pay * 5)), net ? `Nợ nhiều hơn tiền ${months(net / x.pay)} tháng lương` : 'Tiền đang có đủ trả hết nợ', 'Đủ điểm: tiền bằng nợ'],
      ['Quỹ khẩn cấp', 1, clamp(x.low / x.goal), `Phần chưa phải đụng tới: ${tr(Math.max(0, x.low))}`, `Đủ điểm: ${tr(x.goal)}`],
      ['Kiểm soát chi tiêu', 1.5, (x.fit + clamp(1 - x.event / (x.pay * .2)) + clamp(1 - x.later / (x.pay * .1))) / 3, `30 ngày: ${share(x.fit, 1)} ngày trong ngân sách, sự kiện ${tr(x.event)}, Momo trả sau ${tr(x.later)}`, 'Đủ điểm: không vượt, không sự kiện, không trả sau'],
      ['Thu nhập', 1, x.earning ? .5 + .25 * (1 + clamp(over / (x.pay * .2), -1)) : 0, !x.earning ? 'Không có lương' : over < 0 ? `Không tính thưởng, mỗi tháng thiếu ${tr(-over)}` : `Không tính thưởng, mỗi tháng dư ${tr(over)}`, `Đủ điểm: dư ${tr(x.pay * .2)}, bằng 20% lương`],
      ['Ghi sổ, trả đúng hạn', .5, (x.wrote + !x.late) / 2, x.late ? 'Có kỳ nợ chưa thấy ghi trả' : `Ghi ${share(x.wrote, 1)} số ngày, không trễ nợ`, 'Đủ điểm: ghi đủ ngày, không trễ'],
    ].map(([name, max, p, now, aim]) => [name, max, Math.round(p * max * 20) / 20, now, aim]);
  }
  const points = (list) => Math.round(add(list, (x) => x[2]) * 20) / 20;
  const mark = (n, d = 1) => n.toLocaleString('vi-VN', { maximumFractionDigits: d, minimumFractionDigits: d === 1 ? 1 : 0 });
  const rank = (n) => (n < 3 ? 'Báo động' : n < 5 ? 'Còn yếu' : n < 6.5 ? 'Trung bình' : n < 8 ? 'Khá' : 'Tốt');
  const FULL_GOAL = 25e6; // dùng khi Code.gs chưa gửi mục tiêu quỹ khẩn cấp

  function stateNow() {
    const w = data.money, at = data.days.findIndex((d) => d.date === data.today), k = monthNow(), m = data.months[k || 1], p = data.plan, path = walletPath({ far: 2 });
    const days = data.days.slice(Math.max(0, at - 29), at + 1), past = days.filter((d) => d.date < data.today), logged = days.filter((d) => d.spent != null), open = data.debts.filter((d) => d.left > 0);
    const pays = data.months.slice(1).map((x) => x.incomePlan).sort((a, b) => a - b), left = add(open, (d) => d.left);
    // Code.gs cũ chưa gửi lãi suất thì ước tính theo tỷ lệ giữa giá tất toán và tổng các kỳ của kế hoạch
    const nominal = k ? data.months[k].debtPlan : add(data.debts, (d) => d.total), owe = open.every((d) => d.rate != null) ? add(open, (d) => (d.monthly ? payoff(d, d.left / d.monthly) : d.left)) : left * (nominal > 0 ? Math.min(1, w.debt / nominal) : 1);
    const mode = { 'Thắt chặt': 'tight', 'Cân bằng': 'normal', 'Khẩn cấp': 'crisis' }[dayOf(data.today)?.mode] || 'tight';
    return {
      cash: w.total, low: Math.min(w.total, path ? w.saved + path.low.value : w.total), owe, due: add(open, (d) => Math.min(d.monthly || d.left, d.left)), pay: p?.scenarios[data.scenario.value - 1].find((r) => r.pay)?.pay || pays[pays.length >> 1],
      living: p ? p.living[mode] : m.livingPlan, rent: add(data.days.filter((d) => d.month === (k || 1)), (d) => d.alloc[1]), goal: p?.goal || FULL_GOAL,
      fit: logged.length ? logged.filter((d) => !(d.diff < 0)).length / logged.length : 0, event: add(days, (d) => total(d.raw.eventAmt)), later: add(days, (d) => total(d.raw.momo)),
      earning: data.days.slice(Math.max(0, at - 44), at + 1).some((d) => PAYDAY.includes(d.raw.incomeType) && total(d.raw.income)), wrote: past.length ? past.filter((d) => d.spent != null).length / past.length : 1,
      late: data.days.some((d) => d.month === k && d.date < data.today && debtDue(d) > 0),
    };
  }

  /**
   * Chạy tiếp kế hoạch từng tháng theo đúng luật của các sheet KB: trả kỳ hằng tháng, đủ tiền mà vẫn giữ được quỹ tối thiểu thì tất toán
   * khoản lãi cao nhất trước. cash và terms (số kỳ còn lại) là số cuối tháng `from`, sau khi đã trả kỳ của tháng đó.
   */
  function simulate(rows, from, cash, terms, debts, plan) {
    const costly = debts.map((d, i) => i).filter((i) => debts[i].rate > 0).sort((a, b) => debts[b].rate - debts[a].rate), out = [];
    for (let i = from; i <= rows.length; i++) {
      const r = rows[i - 1] || {}, open = terms.some((n) => n > 0), ended = [], paid = [];
      let living = 0;
      if (i > from) {
        living = plan.living[r.lost || cash < 0 ? 'crisis' : !open && cash >= plan.min ? 'normal' : 'tight'];
        const due = add(debts, (d) => (terms[debts.indexOf(d)] ? d.monthly : 0));
        terms = terms.map((n, j) => { if (n === 1) ended.push(debts[j]); return Math.max(0, n - 1); });
        cash += r.pay + r.bonus + r.side - living - r.tet - r.reward - r.rent - due - r.event;
      }
      for (const j of costly) {
        if (!terms[j]) continue;
        const n = payoff(debts[j], terms[j]);
        if (cash - plan.min < n) break;
        cash -= n; paid.push({ debt: debts[j], n }); terms = terms.map((x, z) => (z === j ? 0 : x));
      }
      out.push({ ...r, i, living, cash, terms, paid, ended, owe: add(debts, (d) => payoff(d, terms[debts.indexOf(d)])), due: add(debts, (d) => (terms[debts.indexOf(d)] ? d.monthly : 0)), cleared: open && !terms.some((n) => n > 0) });
    }
    return out;
  }

  /** Dự kiến theo kịch bản s, bắt đầu từ tiền và nợ thật hôm nay. Mỗi tháng có số tiền thấp nhất trước kỳ lương và điểm dự kiến. */
  function future(s, today) {
    const p = data.plan, w = data.money, k = monthNow(), rows = p.scenarios[s], sum = (r) => r.pay + r.bonus + r.side;
    // Tiền còn lại cuối tháng này, đã trừ các kỳ nợ trả ngày 1–10 tháng sau
    let cash = w.spare + w.saved;
    if (k && w.incomeLeft > 0) cash += sum(rows[k - 1]) - sum(p.scenarios[data.scenario.value - 1][k - 1]) - rows[k - 1].reward;
    const terms = data.debts.map((d) => (d.monthly > 0 ? Math.max(0, Math.min(Math.ceil(d.left / d.monthly - .02), d.periods - k - 1)) : 0));
    const path = simulate(rows, k, cash, terms, data.debts, p), last = path[path.length - 1], after = { ...last, event: 0, tet: 0, paid: [] };
    const paydays = (i) => data.days.filter((d) => d.month === i && d.incomePlan);
    const first = (r) => (r.lost ? 0 : add(paydays(r.i).slice(0, -1), (d) => d.incomePlan)); // lương ứng, về trước kỳ lương chính
    const dip = (a, r) => a.cash - r.living - r.tet - r.rent - r.event + first(r);
    path.forEach((x, n) => {
      const a = path[n + 1] || after, b = path[n + 2] || after, near = n === 0;
      x.dip = n ? dip(path[n - 1], x) : null;
      x.payday = paydays(x.i).pop()?.date || data.days.filter((d) => d.month === x.i).pop().date;
      x.name = data.months[x.i].name;
      if (last.i === k) return;
      // Số tiền thấp nhất trong hai tháng sau, chưa trừ khoản tất toán tự chọn của tháng kế tiếp
      const low = Math.min(dip(x, a), dip({ cash: a.cash + add(a.paid, (z) => z.n) }, b));
      x.score = scoreOf({ ...today, cash: x.cash, low, owe: x.owe, due: x.due, living: a.living, rent: a.rent, pay: x.pay || today.pay, earning: near ? today.earning : !x.lost, ...(near ? {} : { fit: 1, event: x.event, later: 0, wrote: 1, late: false }) });
      x.points = points(x.score);
    });
    return path;
  }

  function scoreCard(state) {
    const list = scoreOf(state), sum = points(list), worst = [...list].sort((a, b) => b[1] - b[2] - a[1] + a[2]).slice(0, 2).filter((x) => x[1] > x[2]);
    const color = `var(--${sum < 3 ? 'red' : sum < 5 ? 's3' : sum < 6.5 ? 's5' : 's1'})`;
    return `<div class="cd" id="score"><div class="row"><h2>Điểm tài chính</h2>${data.plan && dayOf(data.today) ? '<button class="quiet link" data-jump="plan">Xem dự kiến các tháng tới</button>' : ''}</div>
      <div class="goals sc"><div>${dial(track(88, 18) + (sum ? arc(88, 18, color, 0, Math.min(sum / 10, .9999), '', 'round') : ''), `Điểm tài chính ${mark(sum, 2)} trên 10`, `<b>${mark(sum, 2)}</b><span class="hint">trên 10</span>`)}
        <p><b>${rank(sum)}</b>${worst.length ? `<small>Mất điểm nhiều nhất ở ${worst.map((x) => `${x[0].toLowerCase()} (−${mark(x[1] - x[2], 2)})`).join(' và ')}.</small>` : ''}</p></div>
        <div class="owes">${list.map(([name, max, n, now, aim]) => goal([name, `${mark(n, 2)}/${mark(max, 2)}`, n / max, now, aim])).join('')}</div></div>
      <p class="hint">Tự chấm lại mỗi khi số liệu trong sổ đổi. "Lúc ít nhất" là ngày còn ít tiền nhất từ nay đến hết hai tháng sau, tính cả ${esc(data.accounts[1].name)}. Đây là thang điểm riêng của sổ này, không phải điểm tín dụng.</p></div>`;
  }

  /** Các mốc của một kịch bản: [ngày, màu, tên, giải thích, số tiền] */
  function milestones(path) {
    const out = [], put = (...x) => out.push(x), goalAt = path.find((x) => x.cash >= data.plan.goal && !x.terms.some((n) => n > 0)), low = path.slice(1).reduce((a, x) => (!a || x.dip < a.dip ? x : a), null), lost = path.filter((x) => x.lost);
    const nextMonth = (x, day) => { const d = data.days.find((z) => z.month === x.i + 1 && +z.date.slice(8) === day); return d ? d.date : x.payday; };
    path.forEach((x, n) => {
      if (n && x.bonus) put(x.payday, 'main', 'Thưởng dự kiến', out.some((z) => z[2] === 'Thưởng dự kiến') ? 'Chưa chắc chắn' : 'Chưa chắc chắn. Không có thì các mốc sau sẽ lùi lại.', '+' + tr(x.bonus));
      if (n && x.tet) put(data.days.find((d) => d.month === x.i).date, 'leaf', 'Chi thêm dịp Tết', 'Trong tháng này', '−' + tr(x.tet));
      x.paid.forEach((z, j) => put(x.payday, 'sand', `Tất toán ${z.debt.name}${x.cleared && j === x.paid.length - 1 ? ', hết nợ' : ''}`, `Bớt ${tr(z.debt.monthly)} mỗi tháng, sau đó còn ${tr(x.cash)}`, '−' + tr(z.n)));
      x.ended.forEach((d, j) => put(d.day <= 10 ? nextMonth(x, d.day) : x.payday, 'sand', `Trả kỳ cuối ${d.name}${x.cleared && !x.paid.length && j === x.ended.length - 1 ? ', hết nợ' : ''}`, `Bớt ${tr(d.monthly)} mỗi tháng`, '−' + tr(d.monthly)));
    });
    for (const e of data.events) if (e.from > data.today && e.plan) put(e.from, 'leaf', e.name, 'Sự kiện đã lên lịch', '−' + tr(e.plan));
    if (lost.length) put(data.days.find((d) => d.month === lost[0].i).date, 'sand', 'Không có thu nhập', `${lost.length} tháng, đến hết ${lost[lost.length - 1].name}`, '');
    if (low) put(data.days[data.days.findIndex((d) => d.date === low.payday) - 1].date, 'soft', low.dip < 0 ? 'Thiếu tiền nhiều nhất' : 'Lúc còn ít tiền nhất', 'Ngay trước kỳ lương, tính cả quỹ', tr(low.dip));
    if (goalAt) put(goalAt.payday, 'main', 'Đủ quỹ khẩn cấp', `Mục tiêu ${tr(data.plan.goal)}`, tr(goalAt.cash));
    return out.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  }

  let planPick = null; // kịch bản đang xem thử; chưa chọn thì theo kịch bản của sheet
  function drawPlan(state) {
    const box = $('plan'), p = data.plan;
    if (!box) return;
    if (!p) { box.innerHTML = `<h2>Kế hoạch sắp tới</h2><p class="mute" style="margin-top:8px">${p === null ? 'Bảng kịch bản trong Google Sheet đã đổi bố cục nên chưa dự kiến được.' : 'Cần dán bản Code.gs mới vào Apps Script rồi triển khai phiên bản mới thì phần này mới hiện.'}</p>`; return; }
    const mine = data.scenario.value - 1, s = planPick ?? mine, all = p.scenarios.map((_, i) => future(i, state)), path = all[s], end = path[path.length - 1], free = path.find((x) => x.cleared), name = (x) => esc(x.name.replace(/\/.*/, ''));
    const done = !path[0].terms.some((n) => n > 0) && !free, rest = data.days.filter((d) => d.month === path[0].i && d.date > data.today).length;
    const now = { label: 'Nay', points: points(scoreOf(state)), tip: `Hôm nay: ${mark(points(scoreOf(state)), 2)} điểm, có ${tr(state.cash)}, nợ ${tr(state.owe)}` }, slack = 1.5 - scoreOf(state)[4][2];
    const cols = [now, ...path.slice(rest >= 10 ? 0 : 1).filter((x) => x.score).map((x) => ({ label: name(x), points: x.points, tip: `Cuối ${x.name}: ${mark(x.points, 2)} điểm, còn ${tr(x.cash)}, ${x.owe > 0 ? `nợ ${tr(x.owe)}` : 'hết nợ'}${x.paid.length ? `. Tất toán ${x.paid.map((z) => z.debt.name).join(', ')}` : ''}${x.lost ? '. Không có thu nhập' : ''}` }))], n = cols.length;
    const lowOf = (a) => Math.min(...a.slice(1).map((x) => x.dip)), when = (a) => { const f = a.find((x) => x.cleared); return f ? name(f) : a[0].terms.some((z) => z > 0) ? 'Chưa' : 'Đã hết'; };
    box.innerHTML = `<div class="row"><h2>Kế hoạch sắp tới</h2><b>${done ? 'Đã hết nợ' : free ? `Hết nợ ${esc(free.name)}` : 'Chưa hết nợ trong 2027'}</b></div>
      <p class="hint">Tính từ tiền và nợ thật hôm nay, nếu tiêu đúng ngân sách. Chọn kịch bản khác để xem thử, không đổi sheet.</p>
      <div class="chips pk" role="radiogroup" aria-label="Kịch bản">${data.scenarios.map((x, i) => `<label><input type="radio" name="plan" value="${i}" ${i === s ? 'checked' : ''}><span>${esc(x)}${i === mine ? ' (đang dùng)' : ''}</span></label>`).join('')}</div>
      <div class="g2 ov2 pl"><div><h3>Điểm dự kiến cuối mỗi tháng</h3><figure class="run pc stk"><div class="plot">${[0, 2, 4, 6, 8, 10].map((t) => `<span class="tick" style="bottom:${t * 10}%"><em>${t}</em></span>`).join('')}
          ${cols.map((c, i) => `<button aria-label="${esc(c.tip)}" data-tip="${esc(c.tip)}" style="left:${i / n * 100}%;width:${100 / n}%"><s class="bit" style="height:${c.points * 10}%;background:var(--${i ? 'acc' : 'edge'})"></s><em>${mark(c.points)}</em></button>`).join('')}</div>
          <div class="ax" aria-hidden="true">${cols.map((c, i) => `<span class="${i % 2 ? 'minor' : ''}" style="left:${(i + .5) / n * 100}%">${c.label}</span>`).join('')}</div>
          <figcaption class="hint">Chỉ hoặc chạm vào một cột để xem tiền và nợ lúc đó.</figcaption></figure>
          ${slack >= .1 ? `<p class="hint" style="margin-top:6px">Nếu vẫn chi như 30 ngày qua thì mỗi cột thấp hơn ít nhất ${mark(slack, 2)} điểm, chưa kể tiền hao đi.</p>` : ''}
          <h3 class="part">So các kịch bản</h3><table><thead><tr><th>Kịch bản</th><th>Hết nợ</th><th>Ít tiền nhất</th><th>Tiền 31/12</th><th>Điểm 31/12</th></tr></thead><tbody>${all.map((a, i) => { const z = a[a.length - 1]; return `<tr class="${i === s ? 'on' : ''}"><th scope="row">${esc(data.scenarios[i])}</th><td>${when(a)}</td><td class="${a[1] && lowOf(a) < 0 ? 'red' : ''}">${a[1] ? tr(lowOf(a)) : ''}</td><td>${tr(z.cash)}</td><td>${z.score ? mark(z.points) : ''}</td></tr>`; }).join('')}</tbody></table></div>
        <div><h3>Các mốc theo kịch bản "${esc(data.scenarios[s])}"</h3><ul>${milestones(path).map(([d, k, t, sub, v]) => `<li class="nx"><em style="--k:var(--${k})">${dm(d)}<small>${DOW[dow(d)]}</small></em><span><strong>${esc(t)}</strong><small>${esc(sub)}</small></span><b>${v}</b></li>`).join('')}
          <li class="nx"><em style="--k:var(--main)">31/12<small>${DOW[dow('2027-12-31')]}</small></em><span><strong>Cuối năm</strong><small>${end.owe > 0 ? `Còn nợ ${tr(end.owe)} theo giá tất toán` : 'Không còn nợ'}</small></span><b>${tr(end.cash)}</b></li></ul></div></div>`;
    chartTips(box.querySelector('.plot'), box.querySelector('figcaption'));
  }

  let spendAll = false, whyShut = false;
  function renderOverview() {
    const view = $('v-tong-quan'), w = data.money, k = monthNow(), m = data.months[k], days = data.days.filter((d) => d.month === k), fromStart = data.days.filter((d) => d.date <= data.today), state = stateNow();
    const owed = debtsOf(), left = add(owed, (d) => d.left), open = owed.filter((d) => d.left > 0).sort((a, b) => b.left - a.left), free = data.months.find((x) => x.debtPlan <= 0), opened = view.querySelector('.alerts')?.open;
    const spend = spentParts(k && spendAll ? fromStart : days, k && spendAll), gone = days.filter((d) => d.date <= data.today).length;
    view.innerHTML = `<div class="head top"><div><h1>Tổng quan</h1><p class="mute">${esc(dayName(data.today))}/${data.today.slice(0, 4)}, kịch bản "${esc(data.scenario.name)}"</p></div><button class="main new" data-new>Ghi khoản mới</button></div>
      ${alertBox(alertsOf(walletPath(), days, m), opened)}
      ${scoreCard(state)}
      <div class="ov3"><div class="cd have"><h2>Tài sản đang có</h2><p class="big">${vnd(w.total)}</p>
          <ul class="list">${data.accounts.map((a) => `<li class="${a.balance ? '' : 'mute'}"><span>${esc(a.name)}</span><span>${vnd(a.balance)}</span></li>`).join('')}</ul>
          <div class="part"><div class="vs">${[['Đang có', w.total, ''], ['Đang nợ, theo giá tất toán', w.debt, 'owe']].map(([n, v, c]) => `<div class="row"><span>${n}</span><b>${tr(v)}</b></div><div class="bar"><i class="${c}" style="width:${Math.max(0, v) / Math.max(w.total, w.debt, 1) * 100}%"></i></div>`).join('')}</div>
          <div class="row"><span>${leftNow() < 0 ? 'Hôm nay đã vượt' : 'Hôm nay còn được tiêu'}</span><b class="${leftNow() < 0 ? 'red' : ''}">${vnd(Math.abs(leftNow()))}</b></div>
          <div class="row"><span>Tài sản ròng ước tính</span><b class="${w.net < 0 ? 'red' : ''}">${vnd(w.net)}</b></div></div></div>
        <div class="cd"><h2>Tiền đã đi đâu</h2>${k ? `<div class="seg sm" role="radiogroup" aria-label="Khoảng thời gian">${[[0, `Tháng ${esc(m.name.replace(/^T/, ''))}`], [1, `Từ ${dm(data.days[0].date)}`]].map(([v, t]) => `<label><input type="radio" name="scope" value="${v}" ${!!v === spendAll ? 'checked' : ''}><span>${t}</span></label>`).join('')}</div>` : ''}
          ${pie(spend, 'Tiền đã chi', k && !spendAll ? `trong ${m.name}` : `từ ${dm(data.days[0].date)}`)}${spend.length ? '' : '<p class="mute">Chưa ghi khoản chi nào.</p>'}</div>
        <div class="cd"><h2>Còn nợ ai</h2>${open.length ? pie(open.map((d) => ({ name: d.name, value: d.left, color: d.color })), 'Nợ còn lại', `${open.length} khoản`) : `<div class="pie">${dial(track(86.5, 27, 'var(--ok)'), 'Đã hết nợ', '<b>Hết nợ</b>')}</div>`}</div></div>
      <div class="cd" id="fc"><h2>Dự báo ví chi tiêu</h2><div class="fcg"><div><div class="say"></div><div class="chart"></div></div>
        <div class="side"><h3>Thử thay đổi</h3><p class="hint">Chỉ là thử, không ghi vào sheet.</p><div class="try"></div></div></div>
        <details class="wy" ${whyShut ? '' : 'open'}><summary><h3>Vì sao ví tăng, giảm</h3></summary><div class="whys"></div></details>
        <p class="hint">Tính theo kế hoạch: ngân sách ngày, ví tháng, sự kiện, tiền trọ, nợ đến hạn và thu nhập dự kiến. Chưa trừ tiền chuyển sang ${esc(data.accounts[1].name)}.</p></div>
      ${dayOf(data.today) ? '<div class="cd" id="plan"></div>' : ''}
      <div class="g2 ov2"><div class="cd"><h2>Vòng nào chưa đầy thì cần để ý</h2>${goalRings(days, owed)}</div>
        <div class="cd"><h2>${esc(m.name)} so với kế hoạch</h2><p class="hint">Vạch đứng là mức kế hoạch cả tháng, đã qua ${gone}/${days.length} ngày.</p>${[['Thu nhập', m.income || 0, m.incomePlan], ['Sinh hoạt, gồm ví tháng', m.living || 0, m.livingPlan, 1], ['Sự kiện', m.event || 0, m.eventPlan, 1]].filter((x) => x[1] || x[2]).map(bullet).join('')}</div></div>
      <div class="cd"><div class="row"><h2>Từng khoản nợ, mỗi nấc là một kỳ</h2><b>${left > 0 ? `Còn ${vnd(left)}` : 'Đã hết nợ'}</b></div><ul class="terms">${[...open, ...owed.filter((d) => d.left <= 0)].map(termRing).join('')}</ul></div>
      ${left > 0 ? `<div class="cd"><div class="row"><h2>Nợ còn lại theo kế hoạch</h2><b>${free ? `Hết nợ ${esc(free.name)}` : 'Chưa hết nợ trong 2027'}</b></div>${debtChart(owed, k, free)}</div>` : ''}`;
    drawForecast(true);
    drawPlan(state);
    view.querySelector('.wy').ontoggle = (e) => { whyShut = !e.target.open; };
    const bars = view.querySelector('.stk.owing');
    if (bars) chartTips(bars.querySelector('.plot'), bars.querySelector('figcaption'));
  }

  $('v-tong-quan').addEventListener('input', (e) => {
    const t = e.target, s = t.dataset;
    if (t.name === 'scope') { spendAll = t.value === '1'; render(); $('v-tong-quan').querySelector(`[name=scope][value="${t.value}"]`).focus({ preventScroll: true }); }
    if (t.name === 'plan') { planPick = +t.value; drawPlan(stateNow()); $('plan').querySelector(':checked').focus({ preventScroll: true }); }
    if (s.try) { trial.on[s.try] = t.checked; drawForecast(); }
    if (s.amt) { trial.n[s.amt] = +t.value; drawForecast(); }
  });

  /** Hộp số nhỏ đi theo con trỏ trên các hình tròn */
  const tipAt = (e) => {
    const t = e.target.closest?.('svg [data-tip]'), box = $('tip');
    box.hidden = !t;
    if (!t) return;
    box.textContent = t.dataset.tip;
    const b = box.getBoundingClientRect();
    box.style.left = Math.max(8, Math.min(innerWidth - b.width - 8, e.clientX - b.width / 2)) + 'px';
    box.style.top = (e.clientY - b.height - 14 < 8 ? e.clientY + 20 : e.clientY - b.height - 14) + 'px';
  };
  for (const n of ['pointermove', 'pointerdown']) document.addEventListener(n, tipAt, { passive: true });
  window.addEventListener('scroll', () => { $('tip').hidden = true; }, { passive: true });

  let wantEntry = false; // vừa bấm "Ghi khoản mới" ở Tổng quan
  function newEntry() {
    if (dayOf(data.today)) { date = data.today; month = dayOf(date).month; }
    wantEntry = true; location.hash = 'ngay';
  }

  /* ---------- Xu hướng: chi tiêu các tháng trước đặt cạnh tháng này ---------- */
  // [mã, tên trong sheet, màu]. Thứ tự này cũng là thứ tự xếp chồng trong biểu đồ
  const GROUPS = [['an', 'Ăn uống', 's1'], ['mua', 'Mua sắm, học, sức khỏe', 's5'], ['so', 'Điện thoại, mạng, đăng ký', 's4'], ['di', 'Đi lại', 's3'], ['choi', 'Đi chơi, sự kiện', 's2'], ['khac', 'Khác, chưa rõ', 'gray']];
  const HOME = 'Tiền trọ, điện nước';
  const groupKey = (name) => (name === HOME ? 'nha' : GROUPS.find((g) => g[1] === name)?.[0] || 'khac');
  const groupName = (key) => (key === 'nha' ? HOME : GROUPS.find((g) => g[0] === key)[1]);
  const OLD_CATS = {
    an: ['Ăn ngoài', 'Đặt online', 'Đồ uống', 'Ăn vặt'], di: ['Di chuyển', 'Book grab', 'Xăng xe', 'Phí gửi xe', 'Bảo dưỡng xe'],
    so: ['Điện thoại', 'Claude', 'Youtube', 'Google', 'Apple', 'Streaming supcription'], choi: ['Đi chơi cuối tuần', 'Đồ chơi', 'Game'], nha: ['Nhà ở', 'Tiền thuê nhà', 'Điện', 'Nước'],
    mua: ['Quần áo', 'Đồ dùng cá nhân', 'Mỹ phẩm', 'Mua sắm đồ gia dụng', 'Cắt tóc', 'Cá nhân, làm đẹp'],
  };
  // Tiền ra khỏi tài khoản nhưng không phải chi tiêu. Khoản quẹt ví trả sau đã tính lúc mua nên lúc trả hóa đơn không tính lại
  const NOT_SPENT = /^(Trả nợ|Hóa đơn ví điện tử|Cho mượn|Tiết kiệm)/, ROUND_UP = /tien le lam tron/i, NOT_SPENT_ITEM = /(^|\s)trả nợ|cho\s.*mượn|tiền lẻ tiết kiệm/i;
  // Sổ này đã ghi MB, Momo và tiền mặt từ ngày đầu của lịch; từ ngày đó file cũ chỉ còn góp các khoản quẹt thẻ
  const overlaps = (day, account) => day >= data.days[0].date && !/credit|tín dụng/i.test(account);

  /** File xuất từ app chi tiêu cũ -> các dòng [ngày, nhóm, danh mục, số tiền, tài khoản] */
  function readOldFile(text) {
    let o;
    try { o = JSON.parse(text); } catch { throw new Error('File này không phải JSON.'); }
    const list = Array.isArray(o) ? o : o?.items;
    if (!Array.isArray(list) || !list.length || !list.every((x) => /^\d{4}-\d\d-\d\d$/.test(x?.date) && x.amount >= 0 && x.category?.name)) throw new Error('File không đúng dạng xuất từ app chi tiêu cũ.');
    if (o.total > list.length) throw new Error(`File chỉ có ${list.length} trong ${o.total} giao dịch. Hãy xuất lại đủ rồi nạp.`);
    const rows = [];
    for (const x of list) {
      const cat = x.category.name.normalize('NFC').trim(), about = String(x.description || '').normalize('NFC'), account = x.account?.name || '', n = Math.round(x.amount);
      if (x.type !== 'expense' || !n || NOT_SPENT.test(cat) || ROUND_UP.test(about) || about === 'Khởi tạo' || overlaps(x.date, account)) continue;
      const key = Object.keys(OLD_CATS).find((k) => OLD_CATS[k].includes(cat)) || guess(cat);
      rows.push([x.date, groupName(x.plan && key !== 'nha' ? 'choi' : key), cat, n, account]);
    }
    if (!rows.length) throw new Error('Không thấy khoản chi nào trong file.');
    return { rows: rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)), skipped: list.length - rows.length };
  }

  /** Món ghi trên trang chỉ có tên, nên xếp nhóm theo từ trong tên */
  const WORDS = [
    ['khac', /^phí\s|^phi\s|^thu phi/], ['so', /điện thoại|(^|\s)(nạp|đt|data|mạng|cước|claude|youtube|google|apple|netflix|spotify|icloud)(\s|$)/], ['mua', /(^|\s)(học|khám|thuốc|giày|quần|áo|tóc)(\s|$)/],
    ['an', /(^|\s)(ăn|uống|cơm|phở|bún|mì|bánh|lẩu|nước|cà phê|cafe|trà|sữa|cháo|xôi|chợ)(\s|$)/], ['di', /(^|\s)(xăng|grab|xe|taxi|bus)(\s|$)/], ['choi', /(^|\s)(chơi|game|phim|cgv)(\s|$)/], ['mua', /(^|\s)mua(\s|$)/],
  ];
  const guess = (name) => { const s = String(name || '').normalize('NFC').toLowerCase(); return WORDS.find((w) => w[1].test(s))?.[0] || 'khac'; };

  /** Chi tiêu trong lịch: [ngày, nhóm, số tiền] */
  function newSpends() {
    const out = [];
    for (const d of data.days) {
      if (d.date > data.today) break;
      const log = itemsOf(d).filter((x) => x.kind === 'Chi'), put = (g, n) => { if (n > 0) out.push([d.date, g, n]); };
      for (const x of log) if (!NOT_SPENT_ITEM.test(x.name.normalize('NFC'))) put(x.cat === CAT.event ? 'choi' : guess(x.name), x.amount);
      const left = total(d.raw.mb) + total(d.raw.momo) + total(d.raw.cash) - sumOf(log), event = Math.max(0, Math.min(left, catLeft(d, 'event')));
      put('choi', event); put('khac', left - event);
      for (const p of paysOf(d)) if (p.type === RENT) put('nha', p.amount); else if (/^Khác/.test(p.type)) put('khac', p.amount);
    }
    return out;
  }

  const oldRows = () => (data.history?.length ? data.history : store.get('old') || []);

  /** Từng tháng: tổng mỗi nhóm và cộng dồn từng ngày, không tính tiền trọ. Tháng đầu thiếu ngày thì bỏ. */
  function trendMonths() {
    const rows = [...oldRows().filter((r) => !overlaps(r[0], r[4])).map((r) => [r[0], groupKey(r[1]), r[3]]), ...newSpends()].filter((r) => r[0] <= data.today);
    const now = data.today.slice(0, 7), first = rows.reduce((a, r) => (r[0] < a ? r[0] : a), data.today), out = [];
    for (let [y, m] = first.split('-').map(Number); ; m === 12 ? (y++, m = 1) : m++) {
      const key = `${y}-${pad(m)}`;
      if (key > now) break;
      if (key === first.slice(0, 7) && +first.slice(8) > 5 && key !== now) continue;
      const mine = rows.filter((r) => r[0].startsWith(key)), len = new Date(y, m, 0).getDate(), by = {}, day = Array(len).fill(0);
      for (const [d, g, n] of mine) { by[g] = (by[g] || 0) + n; if (g !== 'nha') day[+d.slice(8) - 1] += n; }
      let run = 0;
      const upto = (k, g) => add(mine, (r) => (+r[0].slice(8) <= k && (g ? r[1] === g : r[1] !== 'nha') ? r[2] : 0));
      out.push({ key, name: `T${m}/${y}`, label: `T${m}`, len, by, upto, sum: add(day, (v) => v), cum: day.map((v) => (run += v)) });
    }
    return out.slice(-12);
  }

  let vsPick = null; // tháng người dùng chọn để so, hoặc 'tb'. Chưa chọn thì so với tháng trước
  function renderTrend() {
    const all = trendMonths(), cur = all[all.length - 1], past = all.slice(0, -1), last3 = past.slice(-3), d0 = +data.today.slice(8), old = oldRows();
    const mean = (f) => add(last3, f) / last3.length, span = last3.length > 1 ? `${last3[0].label}–${last3[last3.length - 1].label}` : '';
    const picks = [...past.slice(-4).reverse().map((m) => [m.key, m.label]), ...(span ? [['tb', `Trung bình ${span}`]] : [])];
    const trendVs = picks.some((p) => p[0] === vsPick) ? vsPick : picks[0]?.[0] ?? null;
    const one = past.find((m) => m.key === trendVs);
    const vs = one ? { name: one.name, label: one.label, sum: one.sum, upto: one.upto, at: (k) => one.cum[Math.min(k, one.len) - 1] }
      : trendVs ? { name: `Trung bình ${span}`, label: 'Trung bình', sum: mean((m) => m.sum), upto: (k, g) => mean((m) => m.upto(k, g)), at: (k) => mean((m) => m.cum[Math.min(k, m.len) - 1]) } : null;
    const now = cur.sum, then = vs ? vs.upto(d0) : 0, gap = now - then, diff = (n) => (Math.abs(n) < 500 ? 'Bằng' : `${n > 0 ? 'Cao hơn' : 'Thấp hơn'} ${Math.abs(n) < 1e6 ? short(n).replace('−', '') : tr(Math.abs(n), 2)}`);

    // Cộng dồn từng ngày: đường tháng này dừng ở hôm nay, đường so sánh chạy hết tháng
    const n = vs ? Math.max(cur.len, one?.len || 0) : cur.len, H = 240, { top, ticks } = scale(Math.max(now, vs?.sum || 0)), y = (v) => ((1 - v / top) * H).toFixed(1), x = (i) => ((i + .5) / n * 600).toFixed(1);
    const path = (f, k) => 'M' + Array.from({ length: k }, (_, i) => `${x(i)} ${y(f(i + 1))}`).join('L');
    const dayTips = Array.from({ length: n }, (_, i) => `Đến hết ngày ${i + 1}: ${[i < d0 && `${cur.label} ${vnd(cur.cum[i])}`, vs && `${vs.label} ${vnd(vs.at(i + 1))}`].filter(Boolean).join(', ')}`);
    const lines = `<figure class="run pc fcp"><div class="plot" tabindex="0" role="slider" aria-label="Ngày trong tháng" aria-valuemin="1" aria-valuemax="${n}" aria-valuenow="${d0}" aria-valuetext="${esc(dayTips[d0 - 1])}">
        ${ticks.map((t) => `<span class="tick" style="bottom:${t / top * 100}%"><em>${t ? tr(t) : 0}</em></span>`).join('')}
        <svg viewBox="0 0 600 ${H}" preserveAspectRatio="none" aria-hidden="true">${vs ? `<path d="${path(vs.at, n)}" fill="none" stroke="var(--plan)" stroke-width="2" stroke-dasharray="6 4" vector-effect="non-scaling-stroke"/>` : ''}<path d="${path((k) => cur.cum[k - 1], d0)}" fill="none" stroke="var(--acc)" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>
        <span class="cur" hidden></span><i style="left:${(d0 - .5) / n * 100}%;top:${(1 - now / top) * 100}%"></i></div>
      <div class="ax" aria-hidden="true">${Array.from({ length: n }, (_, i) => i + 1).filter((k) => k === 1 || k === n || (k % 5 === 0 && k < n - 2)).map((k) => `<span style="left:${(k - .5) / n * 100}%">${k}</span>`).join('')}</div>
      <div class="key"><span><i class="ln" style="--k:var(--acc)"></i>${cur.name}</span>${vs ? `<span><i class="ln dash2"></i>${esc(vs.name)}</span>` : ''}</div><figcaption class="hint">Kéo ngang trên biểu đồ để xem từng ngày.</figcaption></figure>`;

    const rows = GROUPS.map(([g, name]) => ({ name, now: cur.by[g] || 0, then: vs ? vs.upto(d0, g) : 0 })).filter((r) => r.now || r.then).sort((a, b) => b.now - a.now), most = Math.max(1, ...rows.map((r) => Math.max(r.now, r.then))) * 1.02;
    const groups = rows.map((r) => `<div class="bt"><div class="row"><span>${esc(r.name)}</span><b>${vnd(r.now)}</b></div><div class="bullet"><i style="width:${r.now / most * 100}%"></i>${vs ? `<u style="left:${r.then / most * 100}%"></u>` : ''}</div>
      ${vs ? `<div class="row hint"><span class="${r.now - r.then >= 500 ? 'red' : ''}">${diff(r.now - r.then)}</span><span>${esc(vs.label)}: ${vnd(r.then)}</span></div>` : ''}</div>`).join('');

    // Mỗi tháng một cột, chia theo nhóm
    const hi = scale(Math.max(...all.map((m) => m.sum))), used = GROUPS.filter(([g]) => all.some((m) => m.by[g]));
    const cols = `<figure class="run pc stk"><div class="plot">${hi.ticks.map((t) => `<span class="tick" style="bottom:${t / hi.top * 100}%"><em>${t ? tr(t) : 0}</em></span>`).join('')}
      ${all.map((m, i) => { const by = GROUPS.filter(([g]) => m.by[g]), tip = `${m.name}${m === cur ? ` đến ${dm(data.today)}` : ''}: ${vnd(m.sum)}${by.length ? `, gồm ${by.map(([g, name]) => `${name} ${tr(m.by[g])}`).join('; ')}` : ''}`; return `<button aria-label="${esc(tip)}" data-tip="${esc(tip)}" style="left:${i / all.length * 100}%;width:${100 / all.length}%">${by.map(([g, , c]) => `<s class="bit" style="height:${m.by[g] / hi.top * 100}%;background:var(--${c})"></s>`).join('')}<em>${tr(m.sum)}</em></button>`; }).join('')}</div>
      <div class="ax" aria-hidden="true">${all.map((m, i) => `<span style="left:${(i + .5) / all.length * 100}%">${m.label}</span>`).join('')}</div>
      <div class="key">${used.map(([, name, c]) => `<span><i style="--k:var(--${c})"></i>${esc(name)}</span>`).join('')}</div><figcaption class="hint">Chỉ hoặc chạm vào một cột để xem số.</figcaption></figure>`;

    const show = all.slice(-6), line = (name, f, cls = '') => `<tr class="${cls}"><th scope="row">${esc(name)}</th>${span ? `<td class="mute">${num(mean(f))}</td>` : ''}${show.map((m) => `<td>${num(f(m))}</td>`).join('')}</tr>`;
    const table = `<div class="wide tt" tabindex="0" role="region" aria-label="Bảng chi tiêu theo tháng"><table><thead><tr><th>Nhóm</th>${span ? `<th>TB ${span}</th>` : ''}${show.map((m) => `<th>${m.name}</th>`).join('')}</tr></thead><tbody>
      ${used.map(([g, name]) => line(name, (m) => m.by[g] || 0)).join('')}${line('Cộng, không tính trọ', (m) => m.sum, 'on')}${line(HOME, (m) => m.by.nha || 0)}${line('Tổng chi tiêu', (m) => m.sum + (m.by.nha || 0), 'on')}</tbody></table></div>`;

    const load = (text, cls) => `<button type="button" class="${cls}" data-old>${text}</button>`;
    const note = !old.length ? `<div class="cd oldbox"><div><h2>Thêm chi tiêu các tháng trước</h2><p class="mute">Chọn file "Chi tiêu 2026.json". Số liệu chỉ lưu ${data.history ? 'vào Google Sheet của bạn' : 'trên máy này'}, không đưa lên trang công khai.</p></div>${load('Chọn file', 'main')}</div>`
      : data.history?.length ? '' : `<div class="cd oldbox"><p>Số liệu các tháng trước đang chỉ lưu trên máy này. ${data.history ? 'Lưu vào Google Sheet để xem được trên máy khác.' : 'Muốn xem trên điện thoại, hãy dán bản Code.gs mới vào Apps Script rồi triển khai phiên bản mới.'}</p>${data.history ? '<button type="button" class="main" data-old-save>Lưu vào sheet</button>' : ''}</div>`;
    const at = document.querySelector('#v-xu-huong .wide')?.scrollLeft || 0;
    $('v-xu-huong').innerHTML = `<div class="head top"><div><h1>Xu hướng chi tiêu</h1><p class="mute">Không tính tiền trọ, trả nợ, cho mượn và tiền để dành.</p></div></div>${note}
      ${picks.length > 1 ? `<div class="vsp">${chips('trend-vs', `So ${cur.name} với`, picks, trendVs)}</div>` : ''}
      <div class="g2 ov2"><div class="cd"><h2>${cur.name}, đến hết ${dm(data.today)}</h2><p class="big">${vnd(now)}</p>
          ${vs ? `<p><b class="${gap >= 500 ? 'red' : ''}">${diff(gap)}</b> so với ${one ? `${esc(vs.name)} cùng kỳ` : `${esc(vs.name.toLowerCase().replace(/t(\d)/g, 'T$1'))} cùng kỳ`}${then && Math.abs(gap) >= 500 ? ` (${gap > 0 ? '+' : '−'}${Math.round(Math.abs(gap) / then * 100)}%)` : ''}.</p><p class="hint">Cùng kỳ, đến ngày ${d0}: ${vnd(then)}. Cả tháng: ${vnd(vs.sum)}.</p>` : ''}${lines}</div>
        <div class="cd"><h2>${vs ? 'Nhóm nào tăng, nhóm nào giảm' : 'Theo nhóm'}</h2>${vs ? `<p class="hint">Vạch đứng là ${esc(one ? vs.name : 'mức trung bình')}, cũng tính đến ngày ${d0}.</p>` : ''}${groups || '<p class="mute">Tháng này chưa ghi khoản nào.</p>'}</div></div>
      ${past.length ? `<div class="cd"><h2>Chi tiêu từng tháng</h2><p class="hint">${cur.label} mới tính đến ${dm(data.today)}.</p>${cols}</div>
      <div class="cd"><h2>Bảng so sánh các tháng</h2>${table}</div>` : ''}
      <p class="hint">Món thuộc sự kiện hay chuyến đi nằm hết trong nhóm Đi chơi, kể cả ăn uống và đi lại. Món ghi trên trang được xếp nhóm theo tên món. Tiền mặt của các tháng trước tính lúc rút.${old.length ? ` ${load('Nạp lại file cũ', 'quiet link')}` : ''}</p>
      <input type="file" id="old-file" accept=".json,application/json" hidden>`;
    if ($('v-xu-huong').querySelector('.wide')) $('v-xu-huong').querySelector('.wide').scrollLeft = at || 1e4;
    scrub($('v-xu-huong').querySelector('.fcp'), dayTips);
    const bars = $('v-xu-huong').querySelector('.stk');
    if (bars) chartTips(bars.querySelector('.plot'), bars.querySelector('figcaption'));
  }

  /** Sheet chưa có Code.gs mới thì giữ tạm trên máy này */
  async function saveOld(rows) {
    if (data.history) { await write({ action: 'history', rows }, `Đã lưu ${rows.length} khoản cũ vào sheet`); store.set('old', null); } else { store.set('old', rows); toast('Đã lưu trên máy này', null, null, true); }
    if (tab() === 'xu-huong') render();
  }

  $('v-xu-huong').addEventListener('change', async (e) => {
    if (e.target.name === 'trend-vs') { vsPick = e.target.value; render(); $('v-xu-huong').querySelector(`[name=trend-vs][value="${vsPick}"]`).focus({ preventScroll: true }); }
    if (e.target.id !== 'old-file' || !e.target.files[0]) return;
    const text = await e.target.files[0].text();
    e.target.value = '';
    try {
      const { rows, skipped } = readOldFile(text), day = (iso) => `${dm(iso)}/${iso.slice(0, 4)}`;
      dialog(`<h2>Nạp chi tiêu cũ</h2><p>Có <b>${rows.length} khoản chi</b> từ ${day(rows[0][0])} đến ${day(rows[rows.length - 1][0])}, tổng <b>${vnd(add(rows, (r) => r[3]))}</b> gồm cả tiền trọ.</p>
        <p class="hint" style="margin-top:8px">Bỏ qua ${skipped} giao dịch không phải chi tiêu (trả nợ, trả hóa đơn ví, cho mượn, tiết kiệm) hoặc đã có trong sổ này.</p>${oldRows().length ? '<p style="margin-top:8px">Số liệu cũ đã nạp trước đây sẽ được thay bằng file này.</p>' : ''}`, 'Nạp vào', () => saveOld(rows));
    } catch (x) { toast(x.message); }
  });

  /* ---------- Tiền & nợ ---------- */
  function renderMoney() {
    const w = data.money, owe = data.debts.reduce((a, d) => a + d.left, 0), m = data.months[month];
    const top = Math.max(...data.months.map((x) => Math.max(x.debtPlan, x.debt || 0)), 1);
    const free = data.months.find((x) => x.debtPlan <= 0), ahead = walletAhead();
    const cell = (v) => (v == null ? '<span class="mute">chưa có</span>' : num(v));
    $('v-tien').innerHTML = `${moneyStats()}
    <div class="g2"><div class="col">
      <div class="cd" style="background:var(--main)"><p>Còn phải trả các khoản nợ</p><p class="big">${vnd(owe)}</p>
        <p>${free ? `Theo kịch bản "${esc(data.scenario.name)}", hết nợ vào ${esc(free.name)}.` : 'Kế hoạch hiện tại chưa trả hết nợ trong 2027.'}</p></div>
      <div class="cd"><h2>Từ nay đến cuối tháng</h2><ul class="list">
        <li><span>Tiền trong ví chi tiêu</span><span>${vnd(w.wallet)}</span></li>
        <li><span>Thu nhập còn nhận</span><span>+${vnd(w.incomeLeft)}</span></li>
        <li><span>Khoản cố định còn phải trả</span><span>−${vnd(w.fixedLeft)}</span></li>
        <li><span>Sinh hoạt và sự kiện còn lại</span><span>−${vnd(w.livingLeft + w.eventLeft)}</span></li>
        <li><b>${w.spare < 0 ? 'Sẽ thiếu' : 'Có thể chuyển sang BIDV'}</b><b class="${w.spare < 0 ? 'red' : ''}">${vnd(Math.abs(w.spare))}</b></li></ul>${ahead?.first ? `<p class="hint red">Khoan chuyển: từ ${dm(ahead.first)} ví dự kiến sẽ thiếu.</p>` : ''}</div>
      <div class="cd"><h2>Tài khoản</h2><ul class="list">${data.accounts.map((a, i) => {
        const gap = a.actual == null ? null : a.actual - a.balance;
        return `<li><span>${esc(a.name)}<small class="${gap ? 'red' : ''}">${gap == null ? 'Chưa đối chiếu' : gap ? `Thực tế lệch ${gap > 0 ? '+' : ''}${vnd(gap)}` : 'Khớp thực tế'}</small></span><span>${vnd(a.balance)}<small><button class="quiet link" data-balance="${i}">Nhập số thực</button></small></span></li>`;
      }).join('')}</ul></div></div>
      <div class="cd"><h2>Từng khoản nợ</h2>${data.debts.map((d) => `<div class="debt"><div class="row"><span>${esc(d.name)}</span><b>${vnd(d.left)}</b></div>
        <div class="bar"><i style="width:${d.total ? Math.min(100, d.paid / d.total * 100) : 0}%"></i></div>
        <div class="row hint"><span>${esc(d.status)}</span>${d.left > 0 ? `<span>${vnd(d.monthly)}/tháng, ngày ${d.day}</span>` : ''}</div></div>`).join('')}</div>
    </div>
    <div class="cd"><h2 style="margin-bottom:14px">Nợ còn lại theo kế hoạch</h2><div class="g2" style="align-items:end;gap:28px clamp(20px,4vw,52px)">
      <div class="months">${data.months.map((x, i) => `<button data-pick="${i}" aria-pressed="${i === month}" aria-label="${esc(x.name)}: ${vnd(x.debtPlan)}"><i style="height:${x.debtPlan / top * 84}%"></i><span>${esc(x.name.replace(/\/.*/, ''))}</span></button>`).join('')}</div>
      <table><thead><tr><th>${esc(m.name)}</th><th>Kế hoạch</th><th>Thực tế</th></tr></thead><tbody>
        ${[['Thu nhập', m.incomePlan, m.income], ['Sinh hoạt', m.livingPlan, m.living], ['Sự kiện', m.eventPlan, m.event], ['Tích lũy BIDV', m.savedPlan, m.saved], ['Nợ còn lại', m.debtPlan, m.debt]].map((r) => `<tr><th>${r[0]}</th><td>${num(r[1])}</td><td>${cell(r[2])}</td></tr>`).join('')}</tbody></table>
    </div></div>`;
  }

  function editBalance(i) {
    const a = data.accounts[i];
    dialog(`<h2>${esc(a.name)}</h2><p>Theo sổ: <b>${vnd(a.balance)}</b>. Mở app ngân hàng hoặc đếm tiền rồi nhập số thực tế, phần lệch là khoản chưa ghi.</p>
      <label for="bal">Số dư thực tế</label><input id="bal" class="amount" autocomplete="off" inputmode="text" value="${a.actual == null ? '' : num(a.actual)}"><p class="hint">Để trống để bỏ đối chiếu.</p>`, 'Lưu', async () => {
      const t = $('bal').value.trim(), v = t ? parseMoney(t) : '';
      if (Number.isNaN(v)) throw new Error('Số tiền chưa đúng.');
      await write({ action: 'balance', account: a.name, value: v }, `Đã lưu số dư ${a.name}`);
    });
  }

  /* ---------- Sự kiện ---------- */
  function renderEvents() {
    $('v-su-kien').innerHTML = `<div class="head" style="margin:0"><h1>Sự kiện &amp; chuyến đi</h1><button data-ev="-1">Thêm sự kiện</button></div>
      ${data.events.length ? `<div class="evs">${data.events.map((e, i) => `<article class="cd"><div class="head" style="margin:0"><h3>${esc(e.name)}</h3><button data-ev="${i}">Sửa</button></div>
        <p>${e.from ? `${dayName(e.from)} đến ${dayName(e.to)}` : ''}</p>
        <div class="bar"><i class="${e.spent > e.plan ? 'over' : ''}" style="width:${e.plan ? Math.min(100, e.spent / e.plan * 100) : e.spent ? 100 : 0}%"></i></div>
        <div class="row"><span>Đã chi ${vnd(e.spent)}</span><span>Dự tính ${vnd(e.plan)}</span></div>
        <p class="${e.spent > e.plan ? 'red' : ''}"><b>${e.spent > e.plan ? `Vượt ${vnd(e.spent - e.plan)}` : `Còn ${vnd(e.plan - e.spent)}`}</b></p>
        ${e.verdict ? `<p class="mute">${esc(e.verdict)}</p>` : ''}${e.note ? `<p>${esc(e.note)}</p>` : ''}</article>`).join('')}</div>` : '<p class="mute">Chưa có sự kiện nào.</p>'}`;
  }

  function editEvent(i) {
    const e = data.events[i] || { name: '', from: date, to: date, costs: [], note: '' };
    const [lo, hi] = [data.days[0].date, data.days[data.days.length - 1].date];
    dialog(`<h2>${data.events[i] ? 'Sửa sự kiện' : 'Thêm sự kiện'}</h2>
      <label for="e-name">Tên</label><input id="e-name" maxlength="80" autocomplete="off" value="${esc(e.name)}">
      <div class="two"><div><label for="e-from">Từ ngày</label><input id="e-from" type="date" min="${lo}" max="${hi}" value="${e.from}"></div><div><label for="e-to">Đến ngày</label><input id="e-to" type="date" min="${lo}" max="${hi}" value="${e.to}"></div></div>
      <h3>Dự tính</h3><div class="two">${data.costNames.map((n, k) => `<div><label for="e-c${k}">${esc(n)}</label><input id="e-c${k}" class="money" inputmode="text" autocomplete="off" value="${e.costs[k] ? num(e.costs[k]) : ''}"></div>`).join('')}</div>
      <label for="e-note">Ghi chú</label><input id="e-note" maxlength="300" autocomplete="off" value="${esc(e.note)}">`, 'Lưu sự kiện', async () => {
      const name = $('e-name').value.trim(), from = $('e-from').value, to = $('e-to').value;
      if (!name) throw new Error('Nhập tên sự kiện.');
      if (!from || !to || from > to) throw new Error('"Đến ngày" phải từ "Từ ngày" trở đi.');
      const costs = data.costNames.map((n, k) => { const t = $('e-c' + k).value.trim(), v = t ? parseMoney(t) : 0; if (!(v >= 0)) throw new Error(`Số tiền "${n}" chưa đúng.`); return v; });
      await write({ action: 'event', row: e.row, baseName: e.row ? e.name : undefined, name, from, to, costs, note: $('e-note').value }, `Đã lưu "${name}"`);
    });
  }

  /* ---------- Cài đặt ---------- */
  function settings() {
    dialog(`<h2>Cài đặt</h2>
      <label for="s-sc">Kịch bản áp dụng</label><select id="s-sc">${data.scenarios.map((n, i) => `<option value="${i + 1}" ${i + 1 === data.scenario.value ? 'selected' : ''}>${i + 1}. ${esc(n)}</option>`).join('')}</select>
      <p class="hint" style="margin-top:6px">Đổi kịch bản sẽ tính lại ngân sách, nợ và tích lũy trong cả sheet.</p>
      <h3>Dùng trên điện thoại</h3><p style="margin:8px 0">Sao chép liên kết dưới đây rồi mở trên máy kia. Liên kết có chứa khóa, chỉ gửi cho chính bạn.</p>
      <button type="button" id="s-copy">Sao chép liên kết kết nối</button>
      <h3>Máy này</h3><p style="margin:8px 0">Ngắt kết nối sẽ xóa khóa và số liệu đã lưu tạm trên máy này. Google Sheet không bị ảnh hưởng.</p>
      <button type="button" id="s-off">Ngắt kết nối</button>`, 'Lưu kịch bản', async () => {
      const v = Number($('s-sc').value);
      if (v !== data.scenario.value) await write({ action: 'scenario', value: v }, `Đã đổi sang kịch bản "${data.scenarios[v - 1]}"`);
    });
    $('s-copy').onclick = async () => {
      const link = location.origin + location.pathname + '#ket-noi=' + encodeURIComponent(JSON.stringify(cfg));
      try { await navigator.clipboard.writeText(link); $('s-copy').textContent = 'Đã sao chép'; } catch { $('s-copy').textContent = 'Trình duyệt không cho sao chép'; }
    };
    $('s-off').onclick = () => { ++seq; store.clear(); cfg = null; data = null; $('dlg').close(); $('su-url').value = $('su-key').value = ''; showSetup('Đã ngắt kết nối.'); };
  }

  $('setup').addEventListener('submit', async (e) => {
    e.preventDefault();
    const c = { url: $('su-url').value.trim(), key: $('su-key').value.trim() }, b = $('setup').querySelector('button'), err = $('su-err');
    err.textContent = '';
    if (!okUrl(c.url)) { err.textContent = 'Địa chỉ phải có dạng https://script.google.com/macros/s/…/exec'; return; }
    if (!c.key) { err.textContent = 'Nhập khóa.'; return; }
    ready(false, b, 'Đang kết nối…');
    try {
      const o = await call({ action: 'load' }, c);
      cfg = c; store.set('cfg', c); ++seq;
      accept(o.data);
    } catch (x) { err.textContent = x.message; } finally { ready(true, b, 'Kết nối'); }
  });

  /* ---------- Sự kiện chung ---------- */
  document.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !data) return;
    const s = b.dataset;
    const again = (sel) => document.querySelector(sel)?.focus({ preventScroll: true });
    if (s.go) {
      const inStrip = $('strip').contains(b);
      goDay(s.go);
      if (inStrip) again(`#strip [data-go="${date}"]`); else window.scrollTo(0, 0);
    } else if (s.day) goDay(data.days[+s.day].date);
    else if ('today' in s) goDay(data.today);
    else if ('edit' in s) editDay();
    else if (s.item) editItem(s.item);
    else if (s.split) splitItem(s.split);
    else if (s.open) { date = s.open; location.hash = 'ngay'; window.scrollTo(0, 0); }
    else if (s.month) goMonth(+s.month);
    else if (s.pick) { goMonth(+s.pick); document.querySelector(`[data-pick="${month}"]`).focus({ preventScroll: true }); }
    else if (s.balance) editBalance(+s.balance);
    else if (s.ev) editEvent(+s.ev);
    else if ('new' in s) newEntry();
    else if ('old' in s) $('old-file').click();
    else if ('oldSave' in s) { ready(false, b, 'Đang lưu…'); saveOld(oldRows()).catch((x) => { toast(x.message); ready(true, b, 'Lưu vào sheet'); }); }
    else if (s.jump) $(s.jump).scrollIntoView({ behavior: calm.matches ? 'auto' : 'smooth', block: 'start' });
    else if (b.id === 'sync' && !busy) refresh(true);
    else if (b.id === 'open-settings') settings();
  });

  window.addEventListener('hashchange', () => { if (readLink()) return; if (data) { month = dayOf(date) ? dayOf(date).month : month; window.scrollTo(0, 0); render(); window.scrollTo(0, 0); }
    if (wantEntry) { wantEntry = false; if (getComputedStyle($('open-entry')).display === 'none') $('amount').focus(); else sheet(true); }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !cfg || !data || busy) return;
    const now = isoToday();
    if (now !== seenDay) { if (date === seenDay) { date = now; month = null; } seenDay = now; }
    refresh();
  });

  /** Liên kết từ máy khác chỉ điền sẵn vào ô, người dùng tự bấm Kết nối */
  function readLink() {
    if (!location.hash.startsWith('#ket-noi=')) return false;
    let c = null;
    try { c = JSON.parse(decodeURIComponent(location.hash.slice(9))); } catch { /* liên kết hỏng */ }
    history.replaceState(null, '', location.pathname);
    showSetup(c ? '' : 'Liên kết kết nối bị hỏng. Hãy sao chép lại.');
    if (c) { $('su-url').value = String(c.url || ''); $('su-key').value = String(c.key || ''); }
    return true;
  }

  if (!readLink()) {
    if (!cfg) showSetup();
    else {
      data = store.get('data');
      if (data) render(); else $('v-skel').hidden = false;
      const p = store.get('pending');
      refresh().then(() => {
        if (!p || !data) return;
        if (Date.now() - p.at < 5 * 36e5) toast('Lần trước có một thao tác chưa rõ đã ghi được chưa.', 'Gửi lại', () => write(null, 'Đã ghi xong', p.req).catch((e) => toast(e.message)));
        else { store.set('pending', null); toast('Lần trước có một thao tác chưa rõ đã ghi chưa. Hãy kiểm tra lại ngày đó.'); }
      });
    }
  }
}
