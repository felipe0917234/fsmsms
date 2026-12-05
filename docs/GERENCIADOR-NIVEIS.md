# Gerenciador: pausar conjuntos e anúncios e seleção entre abas (2.62.0)

## Pausar e ativar nos três níveis

Nas abas **Conjuntos** e **Anúncios** do Gerenciador de campanhas há agora, como em Campanhas:

- a coluna **Status** (Ativo, Pausado, Campanha pausada, Conjunto pausado, Rejeitado, Em análise…);
- o botão **Pausar / Ativar** em cada linha;
- caixas de seleção e a barra **Pausar selecionados / Ativar selecionados** (até 100 por vez).

O status vem da Meta, lido junto com a leitura de anúncios (a cada 15 minutos): o status próprio de cada anúncio
(`meta_ad_review.own_status`) e os conjuntos de cada conta (`meta_adsets`). O botão muda o status **próprio** (ligado ou
pausado); a coluna mostra o que de fato acontece (um anúncio ligado dentro de uma campanha pausada aparece como
"Campanha pausada"). O que você muda pelo painel aparece na hora; a leitura seguinte confirma.

A mudança sai pelo mesmo caminho das campanhas: DirectAds e, se ele estiver indisponível, direto na Meta. Fica no
Histórico de alterações e pode ser desfeita. Na pausa em lote só entra quem muda de fato (pausar o que está ligado,
ativar o que está pausado); o resto é avisado na confirmação.

Fica sem botão: linha do NewsBreak, conjunto ou anúncio de conta que o token do painel não lê, e item que a Meta não
lista mais.

## Seleção que vale entre as abas

Como no Gerenciador de Anúncios da Meta:

- Campanhas marcadas continuam marcadas ao trocar de aba e ao voltar.
- Com campanhas marcadas, as abas **Conjuntos, Anúncios, Criativos e Versões** mostram só o que é dessas campanhas.
- Com conjuntos marcados, **Anúncios, Criativos e Versões** mostram só o que é desses conjuntos.
- Uma etiqueta no topo ("Só de 2 campanhas marcadas ×") mostra o filtro; o × tira a seleção.
- As abas mostram quantos estão marcados ("Campanhas · 2 marcadas").
- Marcar ou desmarcar uma campanha limpa o que estava marcado em Conjuntos e Anúncios; marcar um conjunto limpa os anúncios.
- Clicar numa linha (detalhar) continua valendo e tem prioridade sobre a seleção.

As outras abas (Produtos, Contas, Países…) não são filtradas pela seleção.

## Técnico

- Rota `POST /api/actions/status` `{ level: 'campaign' | 'adset' | 'ad', ids, action: 'pause' | 'activate' }` → `actions.setStatus` com origem `painel`.
- Filtros novos em `/api/breakdown`: `rt_campaign_ids` e `rt_adgroup_ids` (ids separados por vírgula).
- Migração 49: `meta_ad_review.own_status` e tabela `meta_adsets` (na consulta livre).
- A lista de conjuntos por conta é uma chamada a mais à Meta por conta a cada leitura; se falhar, a leitura dos anúncios
  segue e a lista anterior de conjuntos é mantida (`ad_review.last_sync.adset_errors`).
