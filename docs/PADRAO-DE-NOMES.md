# Padrão de nomes

Segunda versão do padrão. Vale para campanhas criadas a partir da data da configuração `naming.since` (no fuso do
painel; o valor de fábrica, gravado pela migração 32, é `2026-11-19`, e pode ser alterado). Campanhas anteriores
continuam com o nome que têm e seguem sendo lidas, inclusive as da primeira versão do padrão.

| O quê | Formato | Exemplo |
|---|---|---|
| Conta | `CAnn` | `CA07` |
| Campanha | `[Produto][País][Estrutura][Estratégia][Fase][Página][Criativos][dd/mm]Conta` | `[PrimeHoney][USA][1-10-3][BIDCAP180][TESTE][ML02][IMG01-03-05][18/11]CA07` |
| Conjunto | `CJnn-Público-Gênero-Idade-Posicionamento` | `CJ03-BROAD-T-45+-AUTO` |
| Anúncio | igual ao nome do criativo | `PH-IMG05-V1` |
| Criativo | `PROD-TIPOnn-Vn`, com `-Hn` quando só o gancho muda | `PH-IMG05-V1`, `CC-VID02-H3-V1` |

A ideia: o nome guarda o que se decide no lançamento. O que não cabe num nome fica nas planilhas do painel: a
biblioteca de criativos (ângulo, gancho, formato, editor) e a Organização (cartão, BM e situação de cada conta).

## Regras

- **Conta:** `CA` e o número (`CA01`, `CA02`…). É o apelido da conta no DirectAds; não muda nada na Meta. O código de
  cada conta é dado na planilha de Organização.
- **Produto:** uma palavra, sem espaço (`PrimeHoney`).
- **País:** siglas em maiúsculas, juntas por `+` (`USA`, `USA+CA`).
- **Estrutura:** campanhas-conjuntos-anúncios (`1-10-3`); `x` quando a quantidade varia (`1-5-x`).
- **Estratégia:** `BIDCAP` ou `COSTCAP` com o lance inicial em dólares, sem espaço (`BIDCAP180`, `COSTCAP120`); `CBO`
  ou `ABO` sem número. O número é o lance do lançamento; o lance atual de cada conjunto continua sendo lido da Meta.
- **Fase:** `TESTE` (testando criativo ou estrutura), `VALID` (validando o que passou no teste) ou `ESCALA`.
- **Página:** código da VSL ou página para onde o anúncio leva: letras e dois dígitos (`ML02`, `LP01`, `CC01`).
- **Criativos:** tipo e números de dois dígitos (`IMG01-03-05`, `VID02`, `CAR04`); tipos diferentes juntos por `+`.
- **Data:** `dd/mm` do lançamento.
- **Conjunto:** número de dois dígitos; público sem espaço (`BROAD`, `LAL1`, `RMK30`); gênero `T` (todos), `H` ou `M`;
  idade `45+` ou `35-64`; posicionamento `AUTO`, `FEED`, `REELS`, `STORIES`, `FB`, `IG` ou `MIX`.
- **Criativo:** sigla do produto (as maiúsculas do nome: PrimeHoney → `PH`), tipo (`IMG`, `VID` ou `CAR`), número do
  conceito e versão. A versão sobe quando o mesmo criativo é editado. `-Hn` entra quando só o gancho muda. Versões e
  ganchos somam no código-base (`PH-IMG05`).

## O que isso permite analisar

| Pergunta | Onde |
|---|---|
| Em qual estrutura um criativo funciona melhor | Criativos › Cruzamento (Criativo × Estrutura), ou o botão "Por estrutura" de cada criativo |
| Qual lance inicial rende mais em cada estrutura | Cruzamento: Estrutura × Lance |
| Teste, validação e escala separados | Campanhas › aba Fases |
| Qual página (VSL) converte mais | Campanhas › aba Páginas, ou Cruzamento com Página |
| Qual segmentação de conjunto rende mais | Campanhas › aba Segmentações |
| Qual ângulo vende | Campanhas › aba Ângulos, ou Criativos › Por ângulo |

## Onde isso aparece

- **Tela Nomes** (`#/nomes`): o padrão, o gerador (campanha, modelo para o preset do DirectAds com
  `{{conta_apelido}}`, conjuntos e anúncios) e a conferência do que está em uso.
- **Campanhas:** abas Países, Tipos de criativo, Lançamentos, Versões, Fases, Páginas, Lances, Segmentações e Ângulos;
  clicar numa linha de etiqueta de campanha filtra as campanhas. Campanha nova fora do padrão leva o selo "Nome fora
  do padrão".
- **Biblioteca de criativos** (`#/criativos`): ficha e desempenho de cada criativo, resumo por ângulo e o cruzamento
  de duas dimensões.
- **Alertas:** aviso leve quando há campanha nova fora do padrão.
- **Conector de IA:** `nomenclatura`, `gerar_nomes`, `biblioteca_criativos`, `registrar_criativo`; `desempenho` aceita
  as dimensões `phase`, `page`, `bid_tag`, `targeting` e `angle` e os filtros `fase`, `pagina`, `lance_no_nome` e
  `angulo`.

## Biblioteca de criativos

Uma ficha por código-base (`PH-IMG05`): ângulo, gancho, formato, editor, de qual criativo nasceu, situação
(Testando, Validado, Vencedor, Perdedor, Aposentado), link do arquivo e observações. Tudo informado por você, guardado
só no painel (tabela `creative_library`). O desempenho ao lado é o mesmo da aba Criativos de Campanhas, no período
escolhido, mais CTR e CPM da Meta e quantos anúncios do criativo foram rejeitados. Criativo com nome antigo, fora
do padrão, também pode ter ficha, pelo nome exato.

## Limites

- A dashboard não renomeia nada: campanha se renomeia no Gerenciador e apelido de conta no DirectAds.
- Campanhas antigas ficam em "(não identificada)" nas abas de fase e página e em "(sem lance no nome)" na de lances;
  conjuntos fora do padrão ficam em "(fora do padrão)" na de segmentações.
- Fase, página, lance e país vêm do que está escrito no nome, não da configuração real da campanha.
- O dia de lançamento é a criação da campanha na Meta, convertida para o fuso do painel. Pode cair na véspera da data
  escrita no nome por quem está em Brasília.
- O gasto por criativo, ângulo e segmentação é a divisão do total oficial da campanha entre os anúncios.
- Nomes antigos de criativo, fora do padrão, não são juntados aos códigos novos por suposição.
- Regras em `server/naming.js`; conferência em `server/naming-audit.js`; biblioteca em `server/creative-library.js`;
  testes em `test/naming.test.js` e `test/creative-library.test.js`.
