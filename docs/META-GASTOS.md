# Gastos oficiais Meta — 2.18.0

Em Configurações → Gasto das campanhas do Meta, `Meta — API oficial` usa o token já cadastrado em `meta.tokens`. A coleta faz apenas GET de Insights, por campanha/hora, incluindo campanhas pausadas/com gasto histórico. Contas vêm do cadastro DirectAds; moeda suportada: USD. Uma rodada independente consulta os últimos três dias a cada cinco minutos, respeitando Sincronizar automaticamente. A data de consulta não garante ausência de atraso no processamento da Meta.

Cada conta/janela é gravada em transação após paginação completa e validação de IDs, valores e datas. Horas oficiais são convertidas do fuso da conta para o fuso do painel. Desde a 2.29.0 a leitura oficial é sempre gravada (ver "Regra da 2.29.0" abaixo). Uma lista vazia válida é zero oficial; erros, respostas malformadas, paginação interrompida/repetida e moedas incompatíveis preservam a leitura anterior.

Tabelas aditivas (esquema22): `meta_spend_accounts`, `meta_spend_campaigns`, `meta_spend_days` (cobertura inclusive zero), `meta_spend_hourly` (campanha/hora no fuso identificado), `meta_spend_checks` (comparação com total diário nativo). Dados do RedTrack, DirectAds, H&W e NewsBreak são preservados. Credenciais ficam em secrets, somente no Bearer para a Meta; não são incluídas nos dados analíticos ou logs.

Quando há cobertura oficial, o total da campanha substitui o custo das suas linhas RedTrack, inclusive se for zero ou menor. Nenhum `max(RedTrack,Meta)` é aplicado neste modo. A troca de oferta não duplica o total. Campanhas sem tracking também entram. Sem cobertura oficial, mantém a fonte alternativa existente (DirectAds, ou RedTrack quando não há DirectAds), sinalizada na visão geral; leituras antigas não são substituídas por estimativas. O lucro não inclui projeções por cliques. NewsBreak continua na integração existente via RedTrack.

O total de campanha e as horas cobertas são oficiais; rateios entre ofertas, conjuntos/anúncios e intervalos de 15/30 minutos continuam estimativas baseadas no tracking. Não confundir a soma dos dias nativos de contas com fusos distintos com o dia único do painel. Mudanças de fuso exigem recarregar o período para o novo fuso. O Explorador RedTrack mantém a fonte própria identificada.

Sincronização → Conferir gastos na Meta permite recarregar até62 dias, em blocos de7 dias, sem ações em anúncios/postbacks. Não lança um segundo job enquanto outro roda; falhas por conta ficam no histórico e na cobertura. Alternativa administrativa: `node scripts/meta-spend.js AAAA-MM-DD AAAA-MM-DD --activate`, sob o usuário da aplicação, após backup. O parâmetro activate muda a fonte e requer reinício para o novo agendador. Não usar o banco local para publicar dados.

Validação inclui simulação de paginação, falhas parciais, correções para valores menores, conta sem acesso, zero oficial, fuso cruzando dias, mesma campanha em duas ofertas, campanha sem tracking e NewsBreak com ID coincidente. Conferir também a soma das horas, campanhas e dias em produção após importar o histórico.

## Regra da 2.29.0: a leitura oficial sempre vale

Antes, uma diferença maior que US$ 0,05 entre a soma por hora e o total do dia, em dia fechado, impedia gravar a janela inteira (hoje e os dois dias anteriores) e a conta caía para o DirectAds. Motivação da mudança: o relatório por hora da Meta (`hourly_stats_aggregated_by_advertiser_time_zone`) pode vir com buracos (dia inteiro sem linha, ou horas finais faltando) enquanto o total por campanha/dia vem completo e igual ao total da conta; a regra antiga deixava o gasto dessas contas fora da leitura oficial.

Agora cada conta/janela faz três consultas GET: campanha por hora, campanha por dia (sem quebra) e conta por dia.

- O valor de cada campanha em cada dia da conta é o total oficial por campanha/dia. As horas só dizem como ele se reparte.
- Falta gasto nas horas: a diferença vai para as horas depois da última com linha (até a hora atual, em dia aberto); sem nenhuma linha, é repartida pelo dia; sem hora livre, as horas existentes são ajustadas na mesma proporção.
- Sobra gasto nas horas: em dia fechado as horas são ajustadas para baixo; em dia aberto ficam como vieram (a leitura por hora é a mais recente).
- Diferença de até meio centavo não mexe em nada.
- Nada disso bloqueia a gravação. A rodada só registra avisos ("relatório por hora da Meta incompleto em dd/mm", "total da conta difere da soma das campanhas"), que aparecem na mensagem da sincronização e em `meta_spend.last_sync.notes`, sem tornar a rodada parcial.
- `meta_spend_checks.hourly_spend` guarda o que o relatório por hora devolveu, antes do acerto; `daily_spend`, o total da conta no dia.
- A fonte alternativa (DirectAds, ou RedTrack) só entra quando a consulta é inviável: conta sem permissão, erro da Meta, resposta inválida, paginação quebrada, moeda diferente de USD. Nesses casos a leitura anterior é preservada e os dias nunca lidos ficam sem cobertura oficial.

Limite: quando a Meta não devolve as horas, a repartição pelas horas é uma estimativa (em partes iguais); o total da campanha no dia é o oficial. Em conta com fuso diferente do painel, a parte estimada pode cair no dia vizinho do painel.
