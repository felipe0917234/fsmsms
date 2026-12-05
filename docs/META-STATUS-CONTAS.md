# Status das contas Meta — 2.19.0

Contas de anúncio mostra o estado atual da API oficial: `account_status`, `disable_reason` e `failed_delivery_checks`. Referência: https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-account (v25.0). O cadastro de contas e a existência de forma de pagamento continuam identificados como DirectAds; forma cadastrada não prova cobrança aceita.

Desde a versão 2.19.4, o cartão **Contas ativas** conta IDs de contas Meta únicos com `account_status=1` e leitura confirmada, sem falha e dentro dos 15 minutos de validade do monitor. É independente do período, do gasto e da quantidade de campanhas ativas. Contas sem confirmação atual permanecem no indicador próprio e não são presumidas ativas ou desabilitadas.

Status 2 é desabilitada; 3 é pagamento não liquidado. Estados 8 (liquidação pendente) e 9 (carência) recebem atenção, mas não são classificados como bloqueio: a Meta permite anúncios em veiculação/análise nesses estados. Motivo 3 é risco de pagamento; não identifica necessariamente recusa do banco. Códigos não documentados (por exemplo, 22) aparecem pelo número, sem causa inventada. Não inferir recusa de cartão, saldo insuficiente ou motivo de bloqueio pela ausência de gasto, saldo positivo ou falta de permissão.

O job `meta_accounts` só executa GET, usa tokens existentes e roda a cada cinco minutos quando sincronização automática e token Meta estão habilitados, independente da fonte de gastos. Pode ser executado sozinho em Contas → Consultar status agora ou Sincronização → Meta — status das contas. Não executa gatilhos, ações de anúncio, cobranças ou postbacks. Não envia novas notificações push; avisos aparecem na Visão geral e na aba Alertas.

Migração aditiva23: `meta_account_health` conserva último estado válido, tentativa, erro, horário do diagnóstico e ocorrência; `meta_account_health_history` registra primeira leitura e mudanças confirmadas. Leitura repetida não duplica histórico. Falha não apaga evidência nem confirma recuperação. Diagnóstico opcional falho preserva o anterior com sinalização. Após15min, a leitura fica desatualizada. Perda de acesso aparece separada de desabilitação. A primeira observação não é a data real de bloqueio. Mudanças ocorridas e revertidas entre consultas podem não ser capturadas; não há recuperação retroativa desse histórico.

Armazena apenas código/descrição/resumo das verificações de entrega; descarta `extra_info`, não consulta cartões, extrato ou detalhes da forma de pagamento. Credenciais são redigidas de mensagens; URLs do diagnóstico viram texto neutro. APIs usam autenticação existente; SQL analítico exclui mensagens e diagnósticos brutos. Alertas por ocorrência preservam exclusão/ocultação e voltam em uma nova ocorrência confirmada.

## Contas em operação e contas históricas (2.22.0)

A dashboard separa as contas em dois grupos. É uma organização interna: não altera nem representa o status da conta ou das campanhas na Meta.

- **Em operação**: padrão de toda conta, inclusive das novas. Entram na lista principal, nos contadores e nos avisos.
- **Históricas / fora de operação**: contas que você classificou assim. Ficam fora da lista principal e dos avisos operacionais. Continuam cadastradas, continuam sendo consultadas na Meta e mantêm gastos, cobranças, campanhas e histórico em todos os relatórios.

Regras:

- Nenhuma conta vira histórica sozinha. Falha de acesso ou erro de permissão não reclassifica nem é tratado como conta desativada.
- A classificação vale para o ID real da conta Meta, portanto cobre todos os cadastros repetidos do DirectAds. Cadastros sem ID continuam separados.
- Em Contas de anúncio, o seletor mostra Em operação, Históricas ou Todas. Cada linha tem o botão para mover a conta. O diagnóstico completo das históricas (situação, consulta e erro de acesso) fica na visão Históricas.
- Os contadores do topo informam que se referem às contas em operação. O total cadastrado aparece no seletor e no cartão Históricas.
- Avisos de pagamento pendente, bloqueio e falta de confirmação continuam valendo para as contas em operação.
- Se uma conta histórica tiver gasto depois da classificação (API oficial da Meta ou DirectAds) ou uma campanha com status efetivo Ativo confirmado na Meta, ela reaparece nos avisos e na lista principal com o selo "Histórica · com atividade". Você decide entre Mover para operação e Manter como histórica.
- A rodada de gastos e de status só fica "parcial" por pendência em conta em operação. As históricas sem leitura são contadas à parte na mensagem.
- Cobertura por período: quando parte do gasto Meta de um período não veio da API oficial, a Visão geral informa o valor e as contas, inclusive históricas. A organização não faz um período incompleto parecer completo.

Limites: o gasto lido pelo DirectAds conta como retorno a partir do dia seguinte ao da classificação, no fuso da conta. A API oficial conta a partir da hora seguinte. Status efetivo Ativo de campanha não comprova impressões.

Dados: tabelas `account_scope` (classificação atual) e `account_scope_log` (histórico das mudanças), migração 26. API `POST /api/accounts/organization` e ferramenta MCP `organizar_contas`.
