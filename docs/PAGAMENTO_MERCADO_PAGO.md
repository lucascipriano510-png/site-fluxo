# Pagamento online — Mercado Pago Checkout Pro

**Pagamento LIGADO em produção desde 2026-12-18** (compra real validada:
Pix pedido #98846, R$1,90, baixa única; reconciliação pela API do MP cobre
webhook com assinatura desencontrada). Pós-pagamento redondo no mesmo dia:
recibo com timeline + Acompanhar meu pedido + WhatsApp, Meus Pedidos com
etapa real, kanban no admin e aviso WhatsApp de pagamento (seção abaixo).
Pendente: estornar o teste, remover SKU 9999, trocar `MP_WEBHOOK_SECRET`
pelo segredo de produção correto e anunciar. Sem `MP_ACCESS_TOKEN`, a
função responde `503 payment_not_configured` e o site vende só no WhatsApp.

## Terreno pré-pagamento (conta + número confirmado)

Pix/cartão só pra conta com **telefone verificado**; WhatsApp nunca tem
parede. A confirmação é a **loja enviando o código**: código numérico
de 6 dígitos, uso único, 10 min, só HMAC no banco (chave derivada da
service key — vazar a tabela não revela código), cooldown de 60s entre
envios, máx. 5 emissões/hora, máx. 5 tentativas de digitação (a 5ª
invalida), código novo invalida o anterior. O cliente **digita o
código no site** (`verify_confirm` marca
`site_accounts.phone_verified_at`); cliente nunca manda código pra
loja e o webhook não intercepta nada.

Caminho do envio, sem `api/` novo e sem segredo novo: a Edge Function
`site-account` emite o código (nunca devolve o código ao navegador) e
pede o envio ao endpoint existente `api/meta/whatsapp/send.js` (modo
`type: verification-code`), assinado com HMAC derivado da
`SUPABASE_SERVICE_ROLE_KEY` que os dois lados já têm (injetada na Edge,
env na Vercel). O endpoint só aceita `{phone, purpose, code}` — texto
livre não entra —, confere a janela de 24h no CRM e envia pela WhatsApp
Cloud API oficial (`server/whatsappCloudApi.js`, conexão criptografada
com `META_TOKEN_ENCRYPTION_KEY` da Vercel). O código nunca é logado,
gravado no CRM (registro redigido `[código de confirmação enviado pelo
site]`) nem devolvido em resposta.

**Fora da janela de 24h** (cliente não fala com a loja há mais de 24h,
ou nunca falou): texto livre é proibido pela Meta, então nada é
enviado — a função responde `409 window_closed` +
`template_required: true` e a tela oferece chamar/fechar pelo WhatsApp
(a mensagem do cliente abre a janela e ele pede o código de novo) ou,
na recuperação, o código de recuperação. Resolver fora da janela de
verdade pede um **template de autenticação (categoria AUTHENTICATION,
OTP) aprovado pela Meta** — o `fluxo_codigo_acesso` foi **aprovado pela Meta em 2026-12-19**
(código de teste entregue fora da janela no mesmo dia) e é o caminho
principal dentro/fora da janela; link manual continua como fallback.

- Gate no checkout (antes de criar pedido/queimar cupom): logado +
  verificado + mesmo telefone = zero atrito; senão passo inline
  (criar conta/entrar, correção de telefone divergente, confirmar
  número) e retoma sozinho.
- Trava server-side: `create_preference` exige `account_token` válido,
  conta verificada e telefone do pedido == conta; carimba
  `orders.account_id` antes da reserva. Sem isso 401/403/503 e nenhuma
  cobrança nasce.
- Recibo: volta do MP consulta `status` autenticado com polling curto;
  sacola só limpa com `paid` confirmado. Meus Pedidos mostra badge de
  pagamento e retomar enquanto a reserva vive.
- Recuperação: código de recuperação continua; conta verificada também
  recupera recebendo o código no próprio WhatsApp, digitando no site e
  definindo senha nova (mesmas travas e mesma regra de janela).
- Pedidos nunca somem: leitura por `account_id` OU telefone legado
  (variantes com 55/sem-9).

### Ordem de deploy do backend (não inverter)

1. SQL Editor: `supabase/migrations/20261218_mercado_pago_foundation.sql`
   e depois `supabase/migrations/20261218_pre_pagamento_verificacao.sql`
   (as duas idempotentes).
2. Deploy na Vercel do `api/meta/whatsapp/send.js` novo (modo interno
   `verification-code`) — ele fica inerte até a Edge Function chamar,
   e a Edge só consegue enviar depois que ele estiver no ar.
3. Deploy das Edge Functions `site-account` e `mercado-pago`
   (`verify_jwt = false` nas duas — ver `supabase/config.toml`).
   Envs do envio já existem: `SUPABASE_SERVICE_ROLE_KEY` (injetada na
   Edge, env na Vercel) e `META_TOKEN_ENCRYPTION_KEY` (Vercel);
   `SITE_URL` é opcional pra montar a URL do endpoint (default
   `https://www.fluxooutlet.com.br`), `VERIFY_SEND_URL` sobrescreve.
4. Só então secrets do MP (passo a passo abaixo) e sandbox.

Ligar `MP_ACCESS_TOKEN` com a função `mercado-pago` antiga no ar
pagaria sem a trava de verificação — por isso a ordem importa.

### Link de confirmação manual (ponte até o template aprovar)

Proposta da Vitoria em 2026-12-18: enquanto o template
`fluxo_codigo_acesso` não aprova, quem está fora da janela de 24h não
fica travado — a compra segue normal pelo WhatsApp e a confirmação do
número acontece por **link manual**. Quando o template aprovar, o
link continua existindo como **fallback** (cliente que não recebe o
código, número trocado etc.), não é removido.

Como funciona:

1. Cliente logado e não verificado pede a confirmação no site
   (`verify_manual_request`): nasce um pedido `pending` em
   `site_verification_links`, **sem token nenhum**, anotado com conta
   e telefone canônico. Máx. **3 pedidos/24h por conta**; pedido novo
   cancela o ativo anterior (um vivo por conta, índice único parcial).
2. A equipe vê a fila no admin (`GET /api/admin/orders?mode=verification_links`,
   ativos `pending`/`sent` com nome e telefone) e clica em gerar:
   o servidor cria um token de **32 bytes aleatórios** (base64url),
   grava só o **sha256** (`token_hash`), marca `sent` com validade de
   **12h** e devolve o link `/?confirmar=<token>` **uma única vez**
   pra equipe copiar e mandar manualmente no WhatsApp do cliente.
   Regenerar sobrescreve o hash — o link anterior morre na hora.
   Cancelar encerra o pedido (`cancelled`).
3. Cliente abre o link: `verify_link_info` é público e **não consome**
   (prefetch do WhatsApp não queima o link); mostra só primeiro nome
   e telefone mascarado (últimos 4 dígitos) pra pessoa reconhecer a
   conta. Ao confirmar, `verify_link_confirm` consome **atomicamente**
   (`sent` → `consumed` dentro do prazo; replay/clique duplo cai em
   inválido/usado/expirado), marca `site_accounts.phone_verified_at`
   e cancela outros pedidos ativos da conta.

Travas: o token cru nunca é gravado nem logado (só o hash); abrir o
link não devolve telefone completo nem sessão; **confirmar o link só
verifica o número — nunca devolve token de sessão** (link não é
login, quem confirma entra com a senha normalmente e aí paga online).
A tabela é só `service_role` (RLS sem policy + revoke). Deploy fora
de ordem não quebra: sem a migration
`20261218_link_confirmacao_manual.sql`, `verify_manual_request`
responde `503 verification_not_configured`, a lista do admin volta
vazia com `not_configured: true` e o resto do site segue igual.
Ordem: migration no SQL Editor → deploy da Edge Function
`site-account` e da Vercel (admin) → frontend.

Operação da equipe: conferir nome/telefone do pedido antes de gerar,
mandar o link **só pro número do pedido** (é ele que está sendo
provado), avisar que vale 12h e uma vez só, e nunca pedir o link de
volta — a loja não precisa dele pra nada.

Contrato (Edge Function `site-account` + admin):

```http
POST /functions/v1/site-account
{ "action": "verify_manual_request", "token": "<token da conta>" }
→ { ok: true, requested: true, status: "pending", phone }
→ erros: 401 sessão · 429 rate_limited · 503 verification_not_configured

{ "action": "verify_manual_status", "token": "<token da conta>" }
→ { ok: true, verified: bool, pending: bool, status }

{ "action": "verify_link_info", "link_token": "<token do link>" }
→ { ok: true, valid: true, name, phone_masked, expires_at }
→ { ok: true, valid: false, reason }   // não consome

{ "action": "verify_link_confirm", "link_token": "<token do link>" }
→ { ok: true, verified: true, phone_verified_at }   // sem sessão
→ 409 { ok: false, verified: false, reason }        // usado/expirado/cancelado

GET  /api/admin/orders?mode=verification_links        (admin)
→ { links: [{ id, name, phone, status, requested_at, sent_at, expires_at }] }
→ { links: [], not_configured: true }                 // sem a migration

POST /api/admin/orders                                (admin)
{ "action": "verification_link_generate", "id": "<uuid>" }
→ { ok: true, link, phone, name, expires_at }         // link uma vez só
{ "action": "verification_link_cancel", "id": "<uuid>" }
→ { ok: true, id, status: "cancelled" }
```

## Como funciona

1. Cliente monta o pedido no site (pedido nasce `NOVO`, sem baixa).
2. Ao escolher pagar online, o site chama a Edge Function
   `mercado-pago` (`create_preference`, método `pix` ou `card`).
3. A função localiza o pedido por `order_number` + telefone, **revalida
   itens e valor contra a tabela `products`** (o pedido nasce no navegador,
   então o valor gravado não é confiável sozinho), reserva as peças por
   **~30 minutos** e cria a preferência no Mercado Pago.
   - Pix: **5% off** sobre o valor do pedido.
   - Cartão de crédito: valor cheio, **até 2x só em compra a partir de
     R$50**; abaixo de R$50, **1x** (`installments: 1`).
   - Retirada na loja. Sem frete, sem boleto, sem débito.
   - Exceção da API do MP: "dinheiro em conta" (saldo MP) não pode ser
     excluído e pode aparecer nas duas opções.
4. Cliente paga na página hospedada do MP (`init_point`) e volta para
   `SITE_URL/?pagamento=sucesso|falha|pendente&pedido=<order_number>`.
5. O MP avisa o webhook (`?webhook=1`). A função valida a assinatura
   `x-signature`, **reconsulta o pagamento na API do MP**, confere
   `external_reference` (`fluxo-<order_id>`) e valor, e aplica pela RPC
   `fluxo_mp_apply_payment`:
   - `approved` → `paid_at` + `fluxo_confirm_order_sale` (baixa de estoque,
     pedido `CONCLUÍDO`). **Baixa só aqui, nunca na reserva.**
   - `pending`/`in_process` → mantém a reserva.
   - `rejected`/`cancelled` → libera a reserva, pedido continua `NOVO`
     (cliente pode tentar de novo ou fechar no WhatsApp).
   - Reserva vencida sem pagamento → `payment_status = 'expired'`, peças
     livres para outro pedido. A expiração roda de forma oportunista a cada
     nova tentativa de pagamento.
6. Tudo que o webhook aplica fica em `payment_events` (auditoria, sem PII do
   pagador). Webhook duplicado ou fora de ordem não baixa duas vezes nem
   rebaixa um pagamento aprovado.

Casos que pedem olho humano (a função registra e sinaliza
`needs_attention` no log, nunca resolve sozinha):

- Pagou, mas a peça vendeu no balcão depois que a reserva venceu → pedido
  fica pago e `NOVO`; separar outra peça ou estornar.
- Pagamento aprovado em pedido `CANCELADO` → estornar ou reativar.
- `refunded`/`charged_back` → o estorno **não** devolve estoque sozinho;
  conferir e cancelar o pedido no admin se for o caso (cancelar pedido
  `CONCLUÍDO` devolve o estoque).

Consulta rápida no SQL Editor:

```sql
-- pagos que não concluíram (precisam de atenção)
select id, order_number, name, phone, value, payment_amount, paid_at
from public.orders
where paid_at is not null and status <> 'CONCLUÍDO';

-- reservas ativas agora
select id, order_number, payment_method, payment_amount, payment_reserved_until
from public.orders
where payment_status in ('pending','in_process')
  and payment_reserved_until > now();
```

## Parcelas no cartão (diagnóstico 2026-12-18)

"Não tá oferecendo parcelas" nos testes de 18/12 começou no produto
teste de **R$1,00**, que só tem 1x. A Vitoria esclareceu no mesmo dia:
o **mínimo de R$50 é da compra** pra parcelar, não por parcela.
Regra implantada no site e na Edge Function: compra **a partir de
R$50** pode ir em até **2x no cartão**; compra **abaixo de R$50** vai
em **1x no cartão**, sem promessa de parcela no checkout e com teto
`installments: 1` na preferência. A partir de R$50, o teto é
`installments: 2`, sempre com `default_installments: 1` e os tipos
excluídos (sem débito, sem boleto, sem Pix na opção cartão).

Dois pontos que o código **não** resolve sozinho:

1. **"Sem juros" é configuração da conta, não da preferência.** A
   preferência só limita o teto (`installments: 2`). Quem define se o
   2x sai sem juros (loja assume o custo) ou com juros do comprador é
   o painel do Mercado Pago: **Seu negócio > Custos > Configure os
   parcelamentos > Venda com parcelamento sem juros > Código QR e
   pagamentos on-line → ativar até 2x**, com compra mínima de R$50.
   Sem ativar, o cliente vê 2x **com** juros —
   na conta de teste, R$119,90 virava 2x de R$65,73 (total R$131,46,
   +9,64%). Com a ativação, tem que ser 2x de R$59,95.
2. **Acima de 2x no online continua não existindo, de propósito.** O
   MP até diferenciaria (sem juros até X no painel + resto com juros
   do comprador se o teto da preferência subisse), mas a fundação
   publicada é: online até 2x no cartão pra retirada em compra a partir
   de R$50; abaixo disso, 1x. Enquanto o sem-juros não estiver ativado
   na conta, o site inteiro não anuncia "sem juros" nem valor de parcela
   calculado como metade do total. Subir o teto é decisão da Vitoria,
   não correção de bug.

Como conferir em produção, sem cobrar nada:
`GET /functions/v1/mercado-pago?installments=1` consulta a tabela de
parcelas da conta com o token dos secrets e devolve 1x/2x de R$119,90
+ `interest_free_2x` (true = painel ativado e valendo). Ou no teste
manual: produto real de R$119,90 → cartão → na tela do MP o 2x tem
que ser R$59,95. O checkout do site não promete 2x em compra abaixo
de R$50: mostra cartão em 1x, e a preferência nasce com teto 1x.

## Arquivos

| Arquivo | O quê |
|---|---|
| `supabase/migrations/20261218_mercado_pago_foundation.sql` | Colunas de pagamento em `orders`, tabela `payment_events` (RLS, só `service_role`), RPCs de reserva/aplicação/expiração (só `service_role`) |
| `supabase/migrations/20261218_pre_pagamento_verificacao.sql` | `phone_verified_at`, `site_phone_verifications`, `orders.account_id`/`checkout_request_id`, trigger anti-forja (só aditiva/idempotente) |
| `supabase/functions/mercado-pago/index.ts` | Health, `create_preference` (com trava de conta verificada), `status` autenticado, webhook |
| `supabase/functions/site-account/index.ts` | Conta, `verify_start/confirm` (loja envia, cliente digita), recuperação por WhatsApp, pedidos account_id OU legado |
| `api/meta/whatsapp/send.js` + `server/phoneVerification.js` | Modo interno `verification-code`: assinatura HMAC, janela de 24h, envio oficial, registro redigido no CRM. Webhook não intercepta código |
| `supabase/migrations/20261218_link_confirmacao_manual.sql` | `site_verification_links` (pedido/link manual, só sha256, um ativo por conta, RLS só `service_role`) |
| `server/verificationLink.js` + `api/admin/orders.js` | Lógica pura do link (hash/máscara/validade/TTL 12h) e fila/gerar/cancelar no admin existente, sem `api/` novo |
| `supabase/config.toml` | `[functions.mercado-pago]` e `[functions.site-account]` com `verify_jwt = false` |
| `docs/PAGAMENTO_MERCADO_PAGO.md` | Este documento |

Contrato para o frontend:

```http
GET  /functions/v1/mercado-pago
→ { ok: true, configured: boolean }

POST /functions/v1/mercado-pago
{ "action": "create_preference", "order_number": "12345",
  "phone": "34999998888", "method": "pix",
  "account_token": "<token da conta>" }   // ou "card"
→ { ok: true, init_point, preference_id, amount, method,
    order_number, reserved_until }
→ erros: 503 payment_not_configured | verification_not_configured ·
  401 account_required · 403 phone_not_verified | phone_mismatch ·
  404 order_not_found ·
  409 already_paid | insufficient_stock | price_changed |
      value_below_catalog | product_unavailable | order_not_payable

POST /functions/v1/mercado-pago
{ "action": "status", "order_number": "12345", "phone": "34999998888",
  "account_token": "<token da conta>" }
→ { ok: true, order_status, payment_status, payment_method,
    amount, value, items, paid, paid_at, reserved_until }
```

Contrato da confirmação de número (Edge Function `site-account`):

```http
POST /functions/v1/site-account
{ "action": "verify_start", "token": "<token da conta>" }
→ { ok: true, sent: true, expires_at, phone }        // código NUNCA volta
→ { ok: true, already_verified: true, phone_verified_at, phone }
→ erros: 409 window_closed (+ template_required) · 429 cooldown |
  rate_limited (+ retry_after_seconds) · 503 verification_not_configured

{ "action": "verify_confirm", "token": "<token da conta>", "code": "123456" }
→ { ok: true, verified: true, phone_verified_at, profile }
→ erros: 401 wrong_code (+ attempts_left) | expired | already_used |
  invalidated | too_many_attempts · 409 no_pending_code

{ "action": "recover_whatsapp_start", "phone": "34999998888" }
→ igual ao verify_start (só conta já verificada; senão 403 phone_not_verified)

{ "action": "recover_whatsapp_finish", "phone": "34999998888",
  "code": "123456", "newPassword": "..." }
→ { token, profile, recovery }   // código de recuperação NOVO, uso único
```

Na volta do Checkout Pro (`?pagamento=sucesso`), **não** confiar só no
parâmetro da URL: consultar `status` (o webhook pode levar alguns segundos;
se ainda não estiver `paid`, mostrar "confirmando pagamento" e reconsultar).

## Passo a passo para ligar (Vitoria)

### 1. Conta e aplicação no Mercado Pago

1. Criar/entrar na conta Mercado Pago da loja (a mesma que vai receber;
   conferir se está como PJ/CNPJ se for o caso da loja).
2. **Cadastrar uma chave Pix** na conta MP — sem chave Pix, a opção Pix não
   aparece no Checkout Pro.
3. Entrar em **Mercado Pago Developers → Suas integrações**
   (`mercadopago.com.br/developers/panel/app`) → **Criar aplicação**.
   - Nome: `Fluxo Outlet` (ou similar).
   - Tipo de solução: **Pagamentos online / Checkout Pro**.
4. Dentro da aplicação, abrir **Credenciais de teste** e copiar o
   **Access Token de teste** (começa com `TEST-`).
5. Ainda na aplicação, abrir **Webhooks → Configurar notificações**:
   - URL de produção:
     `https://tapgnlrjhrhewqlpahvg.supabase.co/functions/v1/mercado-pago?webhook=1`
   - Evento: **Pagamentos**.
   - Salvar e copiar a **chave secreta de assinatura** gerada
     (é o `MP_WEBHOOK_SECRET`; não é o access token).
   - A preferência também manda `notification_url` para o mesmo endereço,
     então pode chegar notificação duplicada — a aplicação é idempotente.

> Nunca colar access token nem segredo de webhook no chat, no código ou no
> GitHub. Eles vão direto nos secrets do Supabase (passo 3).

### 2. Migration no Supabase

1. Supabase → **SQL Editor** → colar o conteúdo inteiro de
   `supabase/migrations/20261218_mercado_pago_foundation.sql` → **Run**.
   (Ela é idempotente: rodar de novo não quebra. Não usar `supabase db push`
   sem conferir antes quais migrations antigas já foram aplicadas, para não
   reaplicar coisa velha sem querer.)
2. Colar também o conteúdo inteiro de
   `supabase/migrations/20261218_pre_pagamento_verificacao.sql` → **Run**
   (confirmação de número: `phone_verified_at`,
   `site_phone_verifications`, `orders.account_id`).
3. Conferir: `orders` ganhou as colunas `payment_*`/`paid_at`, existe a
   tabela `payment_events` e `site_accounts` ganhou `phone_verified_at`.

### 3. Secrets da Edge Function

Supabase → **Edge Functions → Secrets** (ou CLI `supabase secrets set`),
começando pelo **teste**:

| Secret | Valor |
|---|---|
| `MP_ACCESS_TOKEN` | Access Token de teste (`TEST-...`) |
| `MP_WEBHOOK_SECRET` | Chave secreta de assinatura do passo 1.5 |
| `SITE_URL` | `https://www.fluxooutlet.com.br` |

`SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` a plataforma já injeta.

### 4. Deploy da função

```bash
supabase functions deploy site-account --no-verify-jwt
supabase functions deploy mercado-pago --no-verify-jwt
```

(ou colar cada `index.ts` no editor de Edge Functions do painel,
mantendo o nome da função e JWT desligado. O deploy da Vercel com o
`api/meta/whatsapp/send.js` novo precisa estar no ar antes de testar a
confirmação de número — é ele quem envia o código no WhatsApp.)

Conferir o health:

```bash
curl https://tapgnlrjhrhewqlpahvg.supabase.co/functions/v1/mercado-pago
# → {"ok":true,"fn":"mercado-pago","configured":true}
```

### 5. Teste em sandbox (credencial de teste)

1. No painel da aplicação → **Contas de teste** → criar um usuário
   **comprador** de teste (e guardar usuário/senha).
2. Fazer um pedido real no site (produto barato ou um produto temporário),
   escolher pagar com **cartão** e seguir para o Checkout Pro de teste.
3. Pagar com cartão de teste do MP, por exemplo:
   - Mastercard `5031 4332 1540 6351`, validade futura (ex.: `11/30`),
     CVV `123`, nome do titular **`APRO`** (aprova) — conferir os cartões
     vigentes na documentação do MP se algum for recusado por dado velho.
   - Nome **`OTHE`** simula recusa genérica: a reserva tem que liberar e o
     pedido continuar `NOVO`.
4. Conferir no banco: pedido `CONCLUÍDO`, `paid_at` preenchido, estoque da
   peça baixado **uma vez**, evento em `payment_events`.
5. Testar o Pix em sandbox só até gerar o QR/código (pagamento Pix de teste
   costuma ficar `pending`): conferir que a reserva fica ativa e expira em
   ~30 min sem baixar estoque. A validação do Pix aprovado é na compra real
   pequena do passo 7.
6. Testar a última peça: reservar num pedido e tentar pagar o mesmo
   tamanho em outro → segundo recebe `409 insufficient_stock`.

### 6. Virar para produção

1. Na aplicação MP → **Credenciais de produção** → copiar o Access Token
   de produção (começa com `APP_USR-`). O MP pode pedir dados da conta/
   negócio para liberar.
2. Trocar **só** o secret `MP_ACCESS_TOKEN` no Supabase pelo de produção.
   Não precisa redeploy: a função lê o secret a cada chamada e passa a
   devolver `init_point` de produção automaticamente.
3. Conferir taxas e prazo de recebimento no painel do MP antes de anunciar
   (Pix e cartão têm custos/prazos diferentes; cartão em 2x tem custo
   maior que 1x — a decisão de absorver é da loja).

### 7. Compra real pequena + estorno

1. Criar um produto temporário barato (ex.: R$ 5,00, estoque 1) ou usar a
   peça mais barata da loja. Fazer o pedido pelo site e pagar via **Pix**
   (valida o caminho completo: preferência → Pix → webhook → baixa).
2. Conferir: dinheiro caiu na conta MP, pedido `CONCLUÍDO`, `paid_at`,
   estoque -1, `payment_events` com `approved`.
3. Repetir com **cartão em 2x** num valor pequeno, se quiser validar o
   parcelamento antes de anunciar.
4. **Estornar** no painel do MP: Atividade → pagamento → Devolver
   dinheiro (total). Depois, cancelar o pedido no admin do site para
   devolver o estoque (o estorno sozinho não devolve) e apagar/desativar o
   produto temporário.
5. Só anunciar o pagamento online depois disso.

### Desligar rápido (se der problema)

Remover o secret `MP_ACCESS_TOKEN` (ou trocar por um inválido): a função
volta a responder `503 payment_not_configured`, o frontend esconde o botão
de pagar online e a loja segue no WhatsApp. A migration é aditiva e pode
ficar.

## Decisões e limites conhecidos

- **Pix 5% sobre o valor total do pedido**, conforme especificado. Atenção:
  a regra atual do carrinho é Pix/cupom **não** incidirem sobre itens em
  oferta do dia. Se um pedido tiver item em oferta, o online dá 5% também
  sobre ele. Se quiser igualar à regra do carrinho, é ajuste na Edge
  Function (calcular a base elegível item a item) antes de ligar.
- Valor do pedido aceito entre **80% e 100% da soma real dos itens**
  (tolerância de cupom). Pedido com preço muito defasado do catálogo atual
  recebe `409` e cai para o WhatsApp — proposital.
- Reserva é só para pagamento online: venda de balcão/WhatsApp pode vender
  a peça reservada (estoque físico é um só). Se o Pix cair depois, o caso
  aparece como "pago sem baixa" para resolver manualmente.
- Sem rate limit próprio na função: `create_preference` exige
  `order_number` + telefone do pedido e só cria preferência para pedido
  `NOVO` existente. Se virar abuso, o próximo passo é limitar por IP.
- Expiração de reservas é oportunista (a cada `create_preference`). Se
  quiser varredura periódica, dá pra agendar
  `select public.fluxo_mp_expire_reservations();` no pg_cron — opcional,
  a disponibilidade já ignora reserva vencida.


## Pós-pagamento: kanban, acompanhamento e aviso (2026-12-18)

Etapa de atendimento é separada do status de venda:
`orders.fulfillment_status` ∈ `recebido → separado →
pronto_retirada|enviado → entregue` (null = aguardando pagamento/legado),
com timestamps por etapa. Trigger em `paid_at` coloca o pedido pago em
`recebido` na mesma transação da baixa e enfileira notificações;
`fluxo_set_fulfillment` (service_role, via admin) avança etapa sem tocar
estoque/status. Admin Pedidos abre em **kanban** (Aguardando pagamento /
Recebido / Separado / Pronto-Enviado / Entregue) com badge de pagamento;
cliente vê a mesma timeline no recibo e em Meus Pedidos, com botões
**Acompanhar meu pedido** e **Falar no WhatsApp**.

Aviso de pagamento: fila idempotente `order_notifications` +
`server/orderNotifications.js` envia WhatsApp pra loja (env
`PAYMENT_ALERT_WHATSAPP`, default número da dona já usado no teste de
template) e confirmação pro cliente, e aviso a cada etapa — **só dentro
da janela de 24h da Meta**; fora dela vira `skipped_window` e o cliente
acompanha em Meus Pedidos (template novo exige sim da Vitoria). E-mail não
tem provedor configurado; a fila já aceita `channel='email'` pra ligar
depois sem mudar o resto. Migration
`20261218_pos_pagamento_kanban.sql` aplicada antes do deploy do site
(o `ADMIN_SELECT` novo depende das colunas).
### Esqueci minha senha (2026-12-19)

Login da gaveta da conta e login do checkout têm **Esqueci minha
senha**: cliente informa o WhatsApp, a loja envia código de 6 dígitos
(template `fluxo_codigo_acesso` fora da janela, texto dentro dela),
ele digita no site e define a senha nova, retomando a compra no
checkout. Receber o código prova a posse do número, então não exige
`phone_verified_at` prévio — ao redefinir, o número fica confirmado.
Resposta do `recover_whatsapp_start` é genérica (número sem conta
recebe o mesmo formato, sem envio) e erro do finish não revela se há
conta. Mesmas travas do código de verificação (10 min, uso único,
cooldown 60s, 5/hora, 5 tentativas). Código de recuperação guardado
continua como alternativa.
