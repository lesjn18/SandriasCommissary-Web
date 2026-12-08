// Boot, login, navigation.
'use strict';

const NAV = [
  { id: 'requisition', label: 'Requisitions' },
  { id: 'inventory', label: 'Inventory' },
  { id: 'purchasing', label: 'Purchasing' },
  { id: 'delivery', label: 'Delivery' },
];

function showLogin() {
  state.me = null;
  $('#app').hidden = true;
  $('#login').hidden = false;
  $('#loginError').textContent = '';
  $('#loginForm').reset();
  $('#loginForm [name=username]').focus();
}

async function enterApp(me) {
  state.me = me.user;
  state.modules = me.modules;
  $('#login').hidden = true;
  $('#app').hidden = false;
  $('#who').innerHTML = `<strong>${esc(me.user.FullName)}</strong><br>${esc(roleName(me.user.Role))}`;
  $('#nav').innerHTML = NAV.filter((n) => me.modules.includes(n.id)).map((n) => `<a href="#/${n.id}" data-nav="${n.id}">${n.label}</a>`).join('');
  await route();
}

async function route() {
  if (!state.me) return;
  const allowed = NAV.filter((n) => state.modules.includes(n.id));
  let page = location.hash.replace('#/', '');
  if (!allowed.some((n) => n.id === page)) {
    page = allowed[0]?.id;
    if (!page) { $('#main').innerHTML = '<div class="card empty">Your account has no modules assigned.</div>'; return; }
    history.replaceState(null, '', '#/' + page);
  }
  $$('[data-nav]').forEach((a) => (a.getAttribute('data-nav') === page ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  const main = $('#main');
  main.innerHTML = '<p class="muted">Loading…</p>';
  try {
    if (page !== 'purchasing') await loadCatalogs();
    await PAGES[page](main);
  } catch (e) {
    if (state.me) main.innerHTML = `<div class="card empty">${esc(e.message)}</div>`;
  }
}

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('button[type=submit]', e.target);
  btn.disabled = true;
  try {
    const d = formData(e.target);
    await POST('/api/login', { username: d.username, password: d.password });
    await enterApp(await GET('/api/me'));
  } catch (err) {
    $('#loginError').textContent = err.message;
  } finally { btn.disabled = false; }
});

$('#logout').onclick = async () => {
  try { await POST('/api/logout'); } catch { /* ignore */ }
  location.hash = '';
  showLogin();
};

window.addEventListener('hashchange', route);

(async () => {
  try { await enterApp(await GET('/api/me')); }
  catch { showLogin(); }
})();
