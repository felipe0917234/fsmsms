// Aplica o visual escolhido antes de a tela aparecer (evita o "piscar" com o visual errado).
(function () {
  var skin = null;
  try { skin = JSON.parse(localStorage.getItem('controle.skin')); } catch (e) { skin = null; }
  var themes = { aurora: '#080c18', studio: '#f3f4f7', carbono: '#090909', brasa: '#121213', ciano: '#04070a' };
  if (!themes[skin]) skin = 'aurora';
  document.documentElement.dataset.skin = skin;
  // cor da barra de status do celular (e da janela do app instalado) já na cor do visual
  var meta = document.getElementById('theme-color'); if (meta) meta.setAttribute('content', themes[skin]);
}());
