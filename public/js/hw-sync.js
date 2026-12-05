// Recebe o pacote enviado pelo favorito "Sincronizar H&W" (aba do H&W Hub) e grava no painel.
const ALLOWED = /^https:\/\/([a-z0-9-]+\.)*hwaffiliate\.com$/;
const msg = document.getElementById('msg'); const detail = document.getElementById('detail'); const open = document.getElementById('open');
let done = false;

window.addEventListener('message', async (e) => {
  if (done || !ALLOWED.test(e.origin) || !e.data || e.data.type !== 'controle-hw-sync') return;
  done = true;
  try { e.source.postMessage('controle-hw-ok', e.origin); } catch { /* a aba de origem pode ter fechado */ }
  if (e.data.error) { msg.textContent = 'O H&W não entregou os dados.'; detail.textContent = `${e.data.error}. Confira se você está logado no H&W Hub e clique no favorito de novo.`; open.hidden = false; return; }
  msg.textContent = 'Gravando no painel…';
  try {
    const res = await fetch('/api/hwhub/ingest', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(e.data.payload), credentials: 'same-origin' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Erro ${res.status}`);
    msg.textContent = 'Pronto! Dados do H&W atualizados.';
    detail.textContent = `${data.orders} pedido(s) e ${data.finances} lançamento(s) do extrato. Pode fechar esta janela.`;
  } catch (err) {
    msg.textContent = 'Não consegui gravar no painel.';
    detail.textContent = err.message;
  }
  open.hidden = false;
});
setTimeout(() => { if (!done) { msg.textContent = 'Nada chegou ainda.'; detail.textContent = 'Esta janela precisa ser aberta pelo favorito "Sincronizar H&W", clicado na aba do H&W Hub com você logado.'; open.hidden = false; } }, 45000);
