# Organização da contingência

Tela **Organização** (`#/organizacao`, menu Tráfego). São as planilhas do painel: contas, cartões, BMs, perfis, páginas
e domínios. Publicada na 2.37.0.

## O que vem sozinho e o que você preenche

| Dado | De onde vem |
|---|---|
| Situação da conta (ativa, desabilitada, pagamento pendente), motivo e desde quando | Meta, consulta a cada 5 minutos (a mesma de Contas de anúncio) |
| Cartão da conta: bandeira e 4 últimos dígitos | Meta, campo `funding_source_details`, a cada 30 minutos |
| BM dona da conta e data de criação | Meta, campos `business` e `created_time` |
| Gasto de hoje, 7 e 30 dias; gasto total; a faturar; limite diário | o que o painel já tinha |
| Código novo (CA01…), fase, "na BM principal", fornecedor, data de compra, custo, observações | você, na planilha |
| Apelido, banco, titular, limite e vencimento do cartão | você |
| Papel da BM (Principal, Origem das contas, Reserva), situação, fornecedor, custo | você |
| Perfis, páginas e domínios | você |

A Meta só informa o cartão das contas **ativas**. Quando a conta cai, o painel mantém o último cartão visto e mostra
desde quando ("último visto na Meta em…"). Onde nunca houve leitura, dá para escolher o cartão à mão. Ordem de valor:
o que a Meta informa agora, depois o que você marcou, depois o último visto.

Cartões e BMs que a Meta informar entram nas planilhas sozinhos. Apagar uma linha dessas só a tira da planilha: se a
Meta continuar informando, ela volta na leitura seguinte.

## Código novo das contas

As contas passam a se chamar `CA01`, `CA02`… O botão **Numerar** dá o próximo número livre às contas em operação que
a Meta não desabilitou (ativas primeiro, depois por nome) e mantém os códigos já dados. Contas desabilitadas e
históricas não recebem número sozinhas; dá para digitar um à mão. Um código não se repete.

A planilha guarda o **plano**. O nome que o painel mostra continua sendo o apelido do DirectAds: quando o apelido for
trocado para o código, a linha aparece como "Já renomeada".

## Cartão: o que fica guardado

Só bandeira e final, como a Meta informa. O painel recusa qualquer campo de cartão com sequência longa de dígitos
("Não guarde o número do cartão aqui"). Número completo, validade e código não têm onde entrar.

O gasto mostrado na planilha de cartões é o das contas em que o cartão está, no fuso de cada conta. Não é a fatura.

## Domínios e blacklist

A planilha Domínios tem a situação "Bloqueado": é a blacklist que também aparece na aba Domínios bloqueados da tela
Rejeições, com motivo e data do bloqueio. Detalhes em `docs/REJEICOES.md`.

## Limites

- A Meta não informa por essa API restrição de BM, de página ou de domínio, nem se uma conta está compartilhada com
  outra BM. Situação de BM, página e domínio e a coluna "Na BM principal" são marcações suas.
- A situação da conta é a última consulta; "observado em" é quando o painel viu a mudança, não a hora em que a Meta
  desabilitou.
- Contas sem acesso do token não têm cartão nem BM lidos.
- Nada aqui renomeia, pausa ou altera conta, cartão, BM ou campanha na Meta nem no DirectAds.

## Para quem mexe no código

- `server/org.js`: cadastros (`saveAsset`, `removeAsset`), leitura na Meta (`syncFunding`, `adopt`), planilhas
  (`accounts`, `cardsSheet`, `bmsSheet`, `domainsSheet`), numeração (`numbering`, `applyNumbering`), exportação.
- Tabelas (migração 31): `org_assets`, `account_org`, `meta_account_funding`, `meta_account_funding_log`. As quatro
  estão liberadas na consulta livre do conector.
- Rotas: `GET /api/org`, `POST /api/org/account`, `/api/org/asset`, `/api/org/asset/delete`, `/api/org/numbering`,
  `/api/org/sync`, `GET /api/org/export?sheet=accounts|cards|bms|profiles|pages|domains`.
- Conector: ferramenta `organizacao` (só leitura).
- A leitura na Meta roda depois da rotina `meta_accounts`, no máximo a cada 30 minutos; o botão "Ler cartões na Meta"
  força. Testes em `test/org.test.js`.
