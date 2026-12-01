import mongoose from 'mongoose';

const OrderItemSchema = new mongoose.Schema({
  produtoId: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'Product', 
    required: function(this: Record<string, unknown>) { return this.tipo_item !== 'personalizado'; }
  },
  nome: {
    type: String
  },
  categoriaId: { type: mongoose.Schema.Types.ObjectId },
  categoria_nome: { type: String, default: '' },
  quantidade: { 
    type: Number, 
    required: true,
    default: 1
  },
  observacao: { type: String, maxlength: 500, default: '' },
  opcoes_escolhidas: [{
    groupId: { type: mongoose.Schema.Types.ObjectId },
    itemId: { type: mongoose.Schema.Types.ObjectId },
    opcao: { type: String, required: true },
    quantidade: { type: Number, required: true },
    preco_centavos: { type: Number, min: 0, default: 0 }
  }],
  tipo_item: { type: String, enum: ['produto', 'combo', 'personalizado'], default: 'produto' },
  personalizacao: {
    descricao: { type: String, maxlength: 3_000, default: '' },
    imagens_referencia: [{
      bucket: { type: String, required: true },
      path: { type: String, required: true },
    }],
  },
  combo_snapshot: {
    mode: { type: String, enum: ['fixed', 'stages'] },
    items: [{
      productId: { type: mongoose.Schema.Types.ObjectId, required: true },
      productName: { type: String, required: true },
      quantidade: { type: Number, min: 1, required: true },
    }],
    etapas: [{
      stageId: { type: mongoose.Schema.Types.ObjectId, required: true },
      nome: { type: String, required: true },
      valor_etapa_centavos: { type: Number, min: 0, default: 0 },
      cobrar_complementos: { type: Boolean, default: true },
      produtoId: { type: mongoose.Schema.Types.ObjectId, required: true },
      produto_nome: { type: String, required: true },
      acrescimo_centavos: { type: Number, min: 0, default: 0 },
      adicionais: [{
        groupId: { type: mongoose.Schema.Types.ObjectId },
        itemId: { type: mongoose.Schema.Types.ObjectId },
        grupo_nome: { type: String, default: '' },
        item_nome: { type: String, required: true },
        quantidade: { type: Number, min: 1, required: true },
        preco_unitario_centavos: { type: Number, min: 0, default: 0 }
      }]
    }]
  },
  preco_unitario: {
    type: Number,
    required: true
  },
  preco_unitario_centavos: { type: Number, min: 0 },
  subtotal: {
    type: Number,
    required: true
  },
  subtotal_centavos: { type: Number, min: 0 },
  resgatado: { type: Boolean, default: false },
  pontos_resgate: { type: Number, min: 0, default: 0 },
  valor_resgate_centavos: { type: Number, min: 0, default: 0 }
});

const OrderSchema = new mongoose.Schema({
  origem: { type: String, enum: ['vitrine', 'admin_manual'], default: 'vitrine', index: true },
  preorder: {
    type: new mongoose.Schema({
      date: { type: String, required: true },
      startTime: { type: String, required: true },
      endTime: { type: String, required: true },
      startsAt: { type: Date, required: true },
      endsAt: { type: Date, required: true },
      timezone: { type: String, required: true },
      minLeadMinutes: { type: Number, required: true },
      depositPercent: { type: Number, min: 0, max: 100, required: true },
      depositCents: { type: Number, min: 0, required: true },
      pixKey: { type: String, default: '' },
      pixInstructions: { type: String, default: '' },
    }, { _id: false }),
    default: undefined,
  },
  tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', index: true },
  orderNumber: { type: Number, min: 1 },
  dailyOrderNumber: { type: Number, min: 1 },
  operationalDate: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
  trackingTokenHash: { type: String, select: false },
  trackingToken: { type: String, select: false },
  trackingTokenPrefix: { type: String, index: true },
  customerBinding: { type: String, enum: ['verified', 'pending'] },
  checkoutSessionId: { type: mongoose.Schema.Types.ObjectId, select: false },
  usuarioId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  cliente: { 
    nome: { type: String, required: true },
    telefone: { type: String, required: true },
    endereco: { type: String, required: true }
  },
  itens: [OrderItemSchema],
  total: { 
    type: Number, 
    required: true 
  },
  total_centavos: { type: Number, min: 0 },
  metodo_pagamento: {
    type: String,
    required: true
  },
  frete: {
    type: Number,
    default: 0
  },
  frete_centavos: { type: Number, min: 0, default: 0 },
  prazo_entrega_min: { type: Number, min: 0, max: 1_440 },
  prazo_entrega_modo: { type: String, enum: ['total', 'preparo_deslocamento'], default: 'total' },
  prazo_entrega_max: { type: Number, min: 0, max: 1_440 },
  regiao_entrega: { type: String, default: '' },
  localizacao_entrega: {
    latitude: { type: Number, min: -90, max: 90 },
    longitude: { type: Number, min: -180, max: 180 },
  },
  tipo_entrega: {
    type: String,
    required: true
  },
  observacoes: {
    type: String,
    default: ''
  },
  troco_para: {
    type: Number,
    default: 0
  },
  talheres: { type: Boolean, default: false },
  talheres_valor_centavos: { type: Number, min: 0, default: 0 },
  desconto_cupom: { type: Number, default: 0 },
  cupom_codigo: { type: String, default: '' },
  pontos_utilizados: { type: Number, default: 0 },
  pontos_creditados: { type: Number, default: 0 },
  loyalty_enabled_at_checkout: { type: Boolean },
  loyalty_points_per_real_snapshot: { type: Number, min: 0 },
  loyalty_points_expected: { type: Number, min: 0 },
  loyaltyCreditApplied: { type: Boolean, default: false },
  loyaltyRedeemReverted: { type: Boolean, default: false },
  valor_desconto_pontos: { type: Number, default: 0 },

  payment_status: { type: String, enum: ['unknown', 'pending', 'partial', 'paid', 'refund_pending', 'refunded'], default: 'unknown' },
  payments: [{
    paymentId: { type: String, required: true },
    requestHash: { type: String },
    type: { type: String, enum: ['payment', 'refund'], required: true },
    amount_cents: { type: Number, min: 1, required: true },
    method: { type: String, required: true },
    note: { type: String, default: '' },
    actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'AdminAccount' },
    createdAt: { type: Date, default: Date.now },
  }],
  paid_amount_cents: { type: Number, min: 0, default: 0 },
  refunded_amount_cents: { type: Number, min: 0, default: 0 },
  cancellation: {
    reason: String,
    stockDisposition: { type: String, enum: ['return', 'loss', 'mixed', 'not_applicable'] },
    items: [{ productId: mongoose.Schema.Types.ObjectId, productName: String, orderedQuantity: Number, returnedQuantity: Number, lostQuantity: Number, pendingQuantity: Number }],
    actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'AdminAccount' },
    createdAt: Date,
  },
  print_history: [{
    kind: { type: String, enum: ['first_print', 'reprint'], required: true },
    actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'AdminAccount', required: true },
    createdAt: { type: Date, default: Date.now },
  }],

  historico_status: [{
    status: { type: String, required: true },
    data: { type: Date, default: Date.now },
    actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'AdminAccount' },
    reason: String,
  }],
  status: { 
    type: String, 
    enum: ['Pendente', 'Preparando', 'Pronto', 'Saiu para Entrega', 'Entregue', 'Cancelado'],
    default: 'Pendente' 
  },
  avaliacao: {
    nota: { type: Number, min: 1, max: 5 },
    comentario: { type: String, maxlength: 1_000, default: '' },
    criadaEm: { type: Date },
    atualizadaEm: { type: Date },
  },
}, { timestamps: true });

OrderSchema.index({ tenantId: 1, createdAt: -1 });
OrderSchema.index({ tenantId: 1, 'preorder.date': 1, status: 1 });
OrderSchema.index({ createdAt: -1 });
OrderSchema.index({ tenantId: 1, usuarioId: 1, createdAt: -1 });
OrderSchema.index({ tenantId: 1, status: 1, createdAt: -1 });
OrderSchema.index(
  { tenantId: 1, orderNumber: 1 },
  { unique: true, partialFilterExpression: { tenantId: { $exists: true }, orderNumber: { $type: 'number' } } },
);
OrderSchema.index(
  { tenantId: 1, operationalDate: 1, dailyOrderNumber: 1 },
  {
    unique: true,
    partialFilterExpression: {
      tenantId: { $exists: true },
      operationalDate: { $type: 'string' },
      dailyOrderNumber: { $type: 'number' },
    },
  },
);

export default ((mongoose.models.Order) || mongoose.model('Order', OrderSchema)) as mongoose.Model<Record<string, any>>;
