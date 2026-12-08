// Delivery module: schedule from approved requisitions, track status, history.
'use strict';

PAGES.delivery = async (main) => {
  main.innerHTML = `
    <div class="page-head"><h1>Deliveries</h1><button class="btn primary" id="dlNew">+ Schedule delivery</button></div>
    <div class="toolbar"><input id="dlQ" type="search" placeholder="Search by delivery, RF, customer, personnel, status…" aria-label="Search deliveries" style="min-width:320px">
      <button class="btn" id="dlRefresh">Refresh</button></div>
    <div id="dlTable"></div>`;

  const load = async () => {
    const rows = await GET('/api/deliveries?q=' + encodeURIComponent($('#dlQ').value));
    $('#dlTable').innerHTML = table([
      { h: 'Delivery', f: (r) => `<strong>${esc(r.DeliveryNumber)}</strong>` },
      { h: 'RF', f: (r) => esc(r.RfNumber) },
      { h: 'Customer', f: (r) => esc(r.CustomerName) },
      { h: 'Assigned to', f: (r) => esc(r.AssignedPersonnel) },
      { h: 'Vehicle', f: (r) => esc(r.Vehicle) },
      { h: 'Scheduled', f: (r) => fmtDateTime(r.ScheduledDate) },
      { h: 'Delivered', f: (r) => fmtDateTime(r.ActualDeliveryDate) },
      { h: 'Status', f: (r) => badge(r.Status) },
      { h: '', cls: 'right', f: (r) => `<button class="btn sm" data-open="${r.DeliveryId}">Open</button>` },
    ], rows, { empty: 'No deliveries found.' });
    $$('[data-open]', main).forEach((b) => (b.onclick = () => deliveryDialog(Number(b.dataset.open), load)));
  };
  $('#dlQ').oninput = () => load().catch(fail);
  $('#dlRefresh').onclick = () => load().catch(fail);
  $('#dlNew').onclick = () => scheduleForm(null, load);
  await load();
};

const localInput = (s) => (s ? String(s).replace(' ', 'T').slice(0, 16) : '');

async function scheduleForm(existing, reload) {
  const [requests, people] = await Promise.all([existing ? [] : GET('/api/deliveries/approved-requests'), GET('/api/deliveries/personnel')]);
  if (!existing && !requests.length) return toast('No approved requests are currently available to schedule.', true);
  const d = new Date(Date.now() + 60 * 60 * 1000);
  const defaultWhen = `${todayStr()}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

  await modal({
    title: existing ? `Edit ${existing.DeliveryNumber}` : 'Schedule delivery',
    body: `
      ${existing ? `<p class="muted" style="margin-top:0">Requisition ${esc(existing.RfNumber)} &middot; ${esc(existing.CustomerName)}</p>` : `
        <label>Approved requisition <select name="rfId" required><option value="">Choose…</option>${requests.map((r) => `<option value="${r.RfId}" data-venue="${esc(r.Venue)}">${esc(r.RfNumber)} — ${esc(r.CustomerName)}</option>`).join('')}</select></label>`}
      <div class="row2">
        <label>Assigned personnel <select name="assignedUserId" required><option value="">Choose…</option>${people.map((p) => `<option value="${p.UserId}" ${existing?.AssignedUserId === p.UserId ? 'selected' : ''}>${esc(p.FullName)} (${esc(roleName(p.Role))})</option>`).join('')}</select></label>
        <label>Vehicle <input name="vehicle" maxlength="100" value="${esc(existing?.Vehicle)}"></label>
      </div>
      <label>Scheduled date and time <input name="scheduledDate" type="datetime-local" required value="${existing ? localInput(existing.ScheduledDate) : defaultWhen}"></label>
      <label>Delivery address <input name="deliveryAddress" required maxlength="250" value="${esc(existing?.DeliveryAddress)}"></label>
      <label>Remarks <textarea name="remarks" maxlength="300">${esc(existing?.Remarks)}</textarea></label>`,
    submitLabel: existing ? 'Save changes' : 'Schedule',
    onOpen: (form) => {
      const sel = form.elements.rfId;
      if (sel) sel.onchange = () => { const v = sel.selectedOptions[0]?.dataset.venue; if (v) form.elements.deliveryAddress.value = v; };
    },
    onSubmit: async (form, close) => {
      const body = formData(form);
      if (existing) { await PUT('/api/deliveries/' + existing.DeliveryId, body); toast('Delivery updated.'); }
      else { const r = await POST('/api/deliveries', body); toast(`Delivery ${r.number} scheduled.`); }
      close(true); reload();
    },
  });
}

async function deliveryDialog(id, reload) {
  const [dl, history] = await Promise.all([GET('/api/deliveries/' + id), GET(`/api/deliveries/${id}/history`)]).catch((e) => { fail(e); return []; });
  if (!dl) return;
  const open = !['Delivered', 'Cancelled'].includes(dl.Status);
  const order = ['Scheduled', 'Preparing', 'Out for Delivery', 'Delivered', 'Cancelled'];

  await modal({
    title: `Delivery ${dl.DeliveryNumber}`, wide: true, hideSubmit: true, cancelLabel: 'Close',
    body: `<dl class="kv">
        <dt>Status</dt><dd>${badge(dl.Status)}</dd>
        <dt>Requisition</dt><dd>${esc(dl.RfNumber)} &middot; ${esc(dl.CustomerName)}</dd>
        <dt>Assigned to</dt><dd>${esc(dl.AssignedPersonnel)} (${esc(roleName(dl.PersonnelRole))})</dd>
        <dt>Vehicle</dt><dd>${esc(dl.Vehicle) || '<span class="muted">none</span>'}</dd>
        <dt>Scheduled</dt><dd>${fmtDateTime(dl.ScheduledDate)}</dd>
        ${dl.ActualDeliveryDate ? `<dt>Delivered</dt><dd>${fmtDateTime(dl.ActualDeliveryDate)}</dd>` : ''}
        <dt>Address</dt><dd>${esc(dl.DeliveryAddress)}</dd>
        ${dl.Remarks ? `<dt>Remarks</dt><dd>${esc(dl.Remarks)}</dd>` : ''}
      </dl>
      ${open ? `<div class="section-title"><h3>Update status</h3></div>
        <div class="row3"><label>New status <select name="newStatus">${order.filter((s) => s !== dl.Status).map((s) => `<option>${s}</option>`).join('')}</select></label>
        <label style="grid-column: span 2">Remarks (optional) <input name="statusRemarks" maxlength="300"></label></div>
        <div class="actions" style="justify-content:flex-start"><button type="button" class="btn primary" data-update>Update status</button>
        <button type="button" class="btn" data-edit>Edit schedule</button></div>` : ''}
      <div class="section-title"><h3>History</h3></div>
      ${table([
        { h: 'When', f: (h) => fmtDateTime(h.ChangedAt) },
        { h: 'From', f: (h) => (h.PreviousStatus ? badge(h.PreviousStatus) : '<span class="muted">—</span>') },
        { h: 'To', f: (h) => badge(h.NewStatus) },
        { h: 'By', f: (h) => esc(h.ChangedByName) }, { h: 'Remarks', f: (h) => esc(h.Remarks) },
      ], history)}`,
    onOpen: (form, close) => {
      form.addEventListener('click', async (e) => {
        try {
          if (e.target.matches('[data-update]')) {
            const status = form.elements.newStatus.value;
            if (!(await confirmBox(`Change the delivery status to '${status}'?`))) return;
            await POST(`/api/deliveries/${id}/status`, { status, remarks: form.elements.statusRemarks.value });
            toast('Delivery status updated.'); close(true); reload();
          } else if (e.target.matches('[data-edit]')) {
            close(true); scheduleForm(dl, reload);
          }
        } catch (err) { fail(err); }
      });
    },
  });
}
