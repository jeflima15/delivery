# ADR 0003: pedido autoritativo no servidor

Status: aceito.

O browser envia IDs e quantidades; o servidor carrega catalogo/configuracao, valida opcoes/estoque/pagamento, calcula centavos/cupom/frete e grava em transacao. `Idempotency-Key` impede duplicidade e tracking opaco evita IDOR.


## Replay, estoque e tempo da loja

- Replay de checkout exige pedido existente vinculado ao tenant e a conta autenticada, alem do mesmo corpo. A chave continua unica por tenant e operacao. Colisao entre contas retorna conflito sem dados. Registros sem vinculo verificavel exigem nova avaliacao do cliente, sem criar outro pedido sob a mesma chave.
- A tentativa incerta do navegador conserva corpo, chave e conta original durante erros de rede, 401/403 e conflitos. A reautenticacao reabre o acesso existente sem desmontar o checkout. Antes do envio, o cliente consulta a sessao e a rota compara a precondicao opcional `X-Checkout-Account-Id` com a identidade autenticada; o header nunca resolve identidade ou tenant. Conflito persistente exige conferir o resultado com a loja, sem gerar nova chave automaticamente.
- Reserva de idempotencia, pedido, baixa e movimentos `sale` sao atomicos. Falha de uma transacao nao altera a reserva de outra tentativa. A janela de replay continua limitada pela retencao atual de 24 horas.
- Cancelamento usa somente as baixas `sale` do tenant e pedido. Snapshots fornecem nomes historicos, sem autorizar credito. Pedidos legados e manuais sem movimento cancelam sem reposicao automatica. Nao preencher historico por inferencia.
- Cada quantidade baixada e classificada como devolvida, perdida por decisao explicita ou pendente de revisao. Produto excluido, convertido em combo ou com controle desativado nao recebe credito automatico. `cancellation.items[].pendingQuantity` registra o pendente. O detalhe administrativo mostra produto e quantidades devolvidas, perdidas e pendentes; esses dados internos nao aparecem no detalhe do cliente. Cancelar novamente nao repete efeitos.
- Disponibilidade usa o fuso IANA resolvido no tenant e um instante da operacao. Ausencia legada usa America/Sao_Paulo. Fuso invalido bloqueia a rota com `INVALID_STORE_TIMEZONE` ate correcao no Master. Novos cadastros e alteracoes validam o fuso.
- Disponibilidade publica carrega o instante da leitura de settings, antes de esperar catalogo. No empate, bootstrap preserva o status operacional ja recebido. Atualizacao de status nao reinicializa o pagamento escolhido.
- Dia civil de filtros/indicadores segue o tenant. Dia operacional de caixa e numeracao continua virando as 06h. Datas civis de encomenda e snapshots de instantes/fuso existentes permanecem historicos.

## Contratos futuros de marketplaces

Proteger desde agora identidade/tenant no servidor, autorizacao por recurso, valores financeiros autoritativos, snapshots historicos e efeitos locais atomicos. As invariantes acima se aplicam tambem a qualquer futura entrada externa.

Apos credenciamento e homologacao, documentar os contratos oficiais de vinculo merchant/tenant, IDs externos, autoridade por campo/canal, autenticacao, deduplicacao de eventos e reconciliacao. Precos, estoque, publicacao de cardapio e transicoes de pedidos dependem desses contratos. Filas, adaptadores e modelos externos serao definidos com uma integracao concreta.
