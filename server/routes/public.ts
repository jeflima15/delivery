import { Router } from 'express';
import { catalogAvailability } from '../domain/catalogAvailability.js';
import Product from '../../src/models/Product.js';
import Category from '../../src/models/Category.js';
import StoreSettings from '../../src/models/StoreSettings.js';
import DeliveryRegion from '../../src/models/DeliveryRegion.js';
import HomeBlock from '../../src/models/HomeBlock.js';
import ComplementGroup from '../../src/models/ComplementGroup.js';
import { effectiveComplementMinimum } from '../../src/lib/complementRules.js';
import { createStoreTheme } from '../../src/lib/theme.js';
import { computeIsStoreOpen, getStoreStatusDetails } from '../../src/lib/storeStatus.js';
import { asyncRoute } from '../middleware/errors.js';
import { resolveTenant } from '../middleware/tenant.js';
import { securityRateLimit } from '../middleware/rateLimit.js';
import { activePreorderSettings } from '../services/preorderService.js';
import { resolvePreorderCartPolicy } from '../domain/preorderScheduling.js';
import { publicStoreIdentity } from '../../src/lib/storeIdentity.js';
import { publicOrigin } from '../services/storefrontHtml.js';

const router = Router({ mergeParams: true });
router.use(resolveTenant);
// Public identity only: safe before merchant/customer authentication, no catalog or private settings.
router.get('/identity', securityRateLimit({ namespace: 'public-identity', limit: 120, windowMs: 60_000 }), asyncRoute(async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('CDN-Cache-Control', 'no-store');
  res.setHeader('Vercel-CDN-Cache-Control', 'no-store');
  const settings = await StoreSettings.findOne({ tenantId: req.tenant!._id }).select('nome_loja logo_url updatedAt').lean();
  const identity = publicStoreIdentity({
    name: settings?.nome_loja || req.tenant!.displayName, logo: settings?.logo_url,
    updatedAt: settings?.updatedAt,
    origin: publicOrigin(process.env.APP_ORIGIN, process.env.NODE_ENV !== 'production'),
    storageOrigin: publicOrigin(process.env.SUPABASE_URL),
  });
  res.json({ success: true, identity });
}));
router.get('/admin.webmanifest', (req, res) => {
  const start = `/${encodeURIComponent(req.tenant!.slug)}/admin`;
  res.type('application/manifest+json').json({ id: start, name: `Pode Vir - ${req.tenant!.displayName}`, short_name: 'Pode Vir',
    start_url: start, scope: `/${encodeURIComponent(req.tenant!.slug)}/`, display: 'standalone', background_color: '#f7f8f3', theme_color: '#08665c',
    icons: [{ src: '/brand/pode-vir-mark.png', type: 'image/png', sizes: 'any', purpose: 'any' }] });
});

export const publicSettingsDto = (settings: Record<string, any> | null | undefined, now = new Date()) => {
  if (!settings) return null;
  const legacyCardEnabled = settings.pagamento_cartao !== false;
  const creditCardEnabled = typeof settings.pagamento_cartao_credito === 'boolean'
    ? settings.pagamento_cartao_credito
    : legacyCardEnabled;
  const debitCardEnabled = typeof settings.pagamento_cartao_debito === 'boolean'
    ? settings.pagamento_cartao_debito
    : legacyCardEnabled;
  return {
    preorders: { ...activePreorderSettings(settings), enabled: settings.preorderEnabled === true, timezone: settings.timezone || 'America/Sao_Paulo' },
    timezone: settings.timezone || 'America/Sao_Paulo',
    serverTime: now.toISOString(),
    statusText: getStoreStatusDetails(settings, now, settings.timezone).text,
    is_open: computeIsStoreOpen(settings, now, settings.timezone),
    manual_is_open: Boolean(settings.is_open),
    pausado_manualmente: Boolean(settings.pausado_manualmente),
    pausado_ate: settings.pausado_ate || null,
    nome_loja: String(settings.nome_loja || ''),
    tagline: String(settings.tagline || ''),
    logo_url: String(settings.logo_url || ''),
    capa_url: String(settings.capa_url || ''),
    logoShape: settings.logoShape || 'squircle',
    theme: createStoreTheme(settings.theme),
    secondaryBanners: Array.isArray(settings.secondaryBanners)
      ? settings.secondaryBanners.map((b: any) => ({
          id: String(b.id || ''),
          imageUrl: String(b.imageUrl || ''),
          active: Boolean(b.active),
          link: String(b.link || ''),
        }))
      : [],
    logisticsOptions: {
      allowPickup: settings.logisticsOptions?.allowPickup !== false,
      allowDelivery: settings.logisticsOptions?.allowDelivery !== false,
      allowDineIn: Boolean(settings.logisticsOptions?.allowDineIn),
    },
    tempo_entrega: String(settings.tempo_entrega || '45-60 min'),
    prazo_entrega_modo: settings.prazo_entrega_modo || 'total',
    tempo_preparo_min: settings.tempo_preparo_min,
    tempo_preparo_max: settings.tempo_preparo_max,
    tempo_deslocamento_min: settings.tempo_deslocamento_min,
    tempo_deslocamento_max: settings.tempo_deslocamento_max,
    whatsapp: String(settings.whatsapp || ''),
    encomendas_personalizadas: {
      ativo: settings.encomendas_personalizadas?.ativo === true,
      titulo: String(settings.encomendas_personalizadas?.titulo || 'Quer algo feito especialmente para você?'),
      texto_botao: String(settings.encomendas_personalizadas?.texto_botao || 'Quero um personalizado'),
      whatsapp: String(settings.encomendas_personalizadas?.whatsapp || settings.whatsapp || ''),
    },
    sobre_texto: String(settings.sobre_texto || ''),
    instagram_url: String(settings.instagram_url || ''),
    cep_loja: String(settings.cep_loja || ''),
    rua_loja: String(settings.rua_loja || ''),
    numero_loja: String(settings.numero_loja || ''),
    bairro_loja: String(settings.bairro_loja || ''),
    cidade_loja: String(settings.cidade_loja || ''),
    estado_loja: String(settings.estado_loja || ''),
    tipo_taxa_entrega: settings.tipo_taxa_entrega === 'fixa' ? 'fixa' : 'bairro_regiao',
    delivery_regions_active_count: settings.tipo_taxa_entrega === 'bairro' ? 0 : settings.delivery_regions_active_count,
    taxa_entrega_fixa: Number(settings.taxa_entrega_fixa || 0),
    taxas_bairros: settings.tipo_taxa_entrega !== 'regiao' && Array.isArray(settings.taxas_bairros)
      ? settings.taxas_bairros.filter((b: any) => b.ativo !== false).map((b: any) => ({
          _id: String(b._id || b.id || ''),
          nome: String(b.nome || ''),
          cidade: String(b.cidade || ''),
          estado: String(b.estado || ''),
          valor: Number(b.valor || 0),
          tempo_estimado: String(b.tempo_estimado || ''),
          bloqueado: Boolean(b.bloqueado),
          deliveryTimeMin: b.deliveryTimeMin == null ? undefined : Number(b.deliveryTimeMin),
          deliveryTimeMax: b.deliveryTimeMax == null ? undefined : Number(b.deliveryTimeMax),
          ativo: true,
        }))
      : [],
    taxa_bairro_padrao: settings.tipo_taxa_entrega !== 'regiao' && settings.taxa_bairro_padrao != null ? Number(settings.taxa_bairro_padrao) : null,
    bloquear_bairros_nao_atendidos: settings.tipo_taxa_entrega === 'regiao' || settings.bloquear_bairros_nao_atendidos !== false,
    abertura_automatica: Boolean(settings.abertura_automatica),
    mensagem_fechado: String(settings.mensagem_fechado || 'Estamos fechados no momento.'),
    horarios_funcionamento: settings.horarios_funcionamento || {},
    pedido_minimo: Number(settings.pedido_minimo || 0),
    frete_gratis_acima_de: Number(settings.frete_gratis_acima_de || 0),
    talheres_ativo: Boolean(settings.talheres_ativo),
    talheres_valor: Number(settings.talheres_valor || 0),
    pagamento_pix: settings.pagamento_pix !== false,
    pagamento_cartao: creditCardEnabled || debitCardEnabled,
    pagamento_cartao_credito: creditCardEnabled,
    pagamento_cartao_debito: debitCardEnabled,
    pagamento_dinheiro: settings.pagamento_dinheiro !== false,
    pagamento_vale_alimentacao: Boolean(settings.pagamento_vale_alimentacao),
    bandeiras_vale_alimentacao: Array.isArray(settings.bandeiras_vale_alimentacao) ? settings.bandeiras_vale_alimentacao : [],
    pagamento_vale_refeicao: Boolean(settings.pagamento_vale_refeicao),
    bandeiras_vale_refeicao: Array.isArray(settings.bandeiras_vale_refeicao) ? settings.bandeiras_vale_refeicao : [],
    chave_pix: String(settings.chave_pix || ''),
    instrucoes_pix: String(settings.instrucoes_pix || ''),
    banner_ativo: Boolean(settings.banner_ativo),
    banner_texto: String(settings.banner_texto || ''),
    cupom_global_ativo: Boolean(settings.cupom_global_ativo),
    fidelidade_ativa: settings.fidelidade_ativa === true,
    pontos_por_real: Number(settings.pontos_por_real || 1),
    valor_ponto_reais: Number(settings.valor_ponto_reais || 0.05),
  };
};

export const publicCategoryDto = (category: Record<string, any>) => ({
  _id: String(category._id),
  nome: String(category.nome || ''),
  descricao: String(category.descricao || ''),
  ordem: Number(category.ordem ?? 999),
});

export const publicProductDto = (product: Record<string, any>, globalGroups: Record<string, any>[] = [], settings?: Record<string, any> | null, products: Record<string, any>[] = []) => {
  let preorder = null;
  if (settings?.preorderEnabled) {
    const agenda = activePreorderSettings(settings);
    const fixed = product.tipo === 'combo' && (product.combo_mode === 'fixed' || (product.combo_itens_fixos?.length && !product.combo_etapas?.length));
    const children = fixed ? products.filter((child) => product.combo_itens_fixos?.some((item: any) => String(item.produtoId) === String(child._id))) : [];
    preorder = { ...resolvePreorderCartPolicy({ ...agenda, acceptingPreorders: true }, [product, ...children].map((entry) => entry.preorderDraft || {})), acceptingPreorders: agenda.acceptingPreorders };
  }
  const isEsgotado = Boolean(product.esgotado || (product.controlar_estoque && Number(product.estoque || 0) <= 0));
  const isEstoqueBaixo = Boolean(product.controlar_estoque && Number(product.estoque || 0) > 0 && Number(product.estoque || 0) <= Number(product.estoque_minimo || 0));

  const productId = String(product._id);
  const categoriaId = product.categoriaId ? String(product.categoriaId) : null;

  const matchingGlobals = globalGroups.filter((g) => {
    const matchesProd = Array.isArray(g.produtos_vinculados) && g.produtos_vinculados.some((id: any) => String(id) === productId);
    const matchesCat = categoriaId && Array.isArray(g.categorias_vinculadas) && g.categorias_vinculadas.some((id: any) => String(id) === categoriaId);
    return matchesProd || matchesCat;
  });

  const formattedGlobals = matchingGlobals.map((g) => ({
    _id: String(g._id),
    nome: String(g.nome || ''),
    obrigatorio: Boolean(g.obrigatorio),
    minimo: effectiveComplementMinimum(g),
    maximo: Number(g.maximo ?? 1),
    itens: Array.isArray(g.itens)
      ? g.itens.filter((i: any) => i.ativo !== false).map((i: any) => ({
          _id: String(i._id || i.id),
          nome: String(i.nome || ''),
          descricao: String(i.descricao || ''),
          preco: Number(i.preco || 0),
          preco_centavos: Number.isSafeInteger(i.preco_centavos) && (i.preco_centavos > 0 || !i.preco) ? i.preco_centavos : (i.preco ? Math.round(Number(i.preco) * 100) : 0),
          maximo: Number(i.maximo || 0),
          ativo: true,
        }))
      : [],
  }));

  const localGroups = Array.isArray(product.grupos_adicionais)
    ? product.grupos_adicionais.map((g: any) => ({
        _id: g._id ? String(g._id) : g.id ? String(g.id) : undefined,
        nome: String(g.nome || ''),
        obrigatorio: Boolean(g.obrigatorio),
        minimo: effectiveComplementMinimum(g),
        maximo: Number(g.maximo ?? 1),
        itens: Array.isArray(g.itens)
          ? g.itens.filter((i: any) => i.ativo !== false).map((i: any) => ({
              _id: i._id ? String(i._id) : i.id ? String(i.id) : undefined,
              nome: String(i.nome || ''),
              descricao: String(i.descricao || ''),
              preco: Number(i.preco || 0),
              preco_centavos: Number.isSafeInteger(i.preco_centavos) && (i.preco_centavos > 0 || !i.preco) ? i.preco_centavos : (i.preco ? Math.round(Number(i.preco) * 100) : 0),
              maximo: Number(i.maximo || 0),
              ativo: true,
            }))
          : [],
      }))
    : [];

  const combinedGroups = [...localGroups, ...formattedGlobals];

  return {
    _id: productId,
    tipo: product.tipo === 'combo' ? 'combo' : 'produto',
    nome: String(product.nome || ''),
    preorder,
    descricao: String(product.descricao || ''),
    preco: Number(product.preco || 0),
    preco_centavos: product.preco_centavos,
    preco_antigo: Number(product.preco_antigo || 0),
    preco_antigo_centavos: product.preco_antigo_centavos,
    imagem: String(product.imagem || ''),
    personalizavel: Boolean(product.personalizavel),
    quantidade_total_opcoes: Number(product.quantidade_total_opcoes || 0),
    opcoes_disponiveis: Array.isArray(product.opcoes_disponiveis) ? product.opcoes_disponiveis : [],
    esgotado: isEsgotado,
    catalogAvailability: catalogAvailability(product, products),
    estoque_baixo: isEstoqueBaixo,
    categoriaId,
    ativo: product.ativo !== false,
    ordem: Number(product.ordem ?? 999),
    ordem_categoria: Number(product.ordem_categoria ?? 999),
    destaque: Boolean(product.destaque),
    selo_destaque: String(product.selo_destaque || ''),
    promocao: Boolean(product.promocao),
    pode_resgatar: Boolean(product.pode_resgatar),
    pontos_resgate: Number(product.pontos_resgate || 0),
    exclusivo_combo: Boolean(product.exclusivo_combo),
    permite_talheres: Boolean(product.permite_talheres),
    grupos_adicionais: combinedGroups,
    combo_mode: product.tipo === 'combo' ? (product.combo_mode || (Array.isArray(product.combo_itens_fixos) && product.combo_itens_fixos.length > 0 ? 'fixed' : 'stages')) : undefined,
    combo_preco_base_centavos: product.tipo === 'combo' && typeof product.combo_preco_base_centavos === 'number' ? product.combo_preco_base_centavos : undefined,
    combo_itens_fixos: product.tipo === 'combo' && Array.isArray(product.combo_itens_fixos)
      ? product.combo_itens_fixos.map((item: any) => ({
          produtoId: String(item.produtoId?._id || item.produtoId),
          quantidade: Number(item.quantidade || 1),
        }))
      : [],
    combo_etapas: product.tipo === 'combo' && Array.isArray(product.combo_etapas)
      ? product.combo_etapas.map((stage: any) => ({
          _id: String(stage._id),
          nome: String(stage.nome || ''),
          ordem: Number(stage.ordem || 0),
          valor_etapa_centavos: Number(stage.valor_etapa_centavos || 0),
          cobrar_complementos: stage.cobrar_complementos !== false,
          opcoes: Array.isArray(stage.opcoes) ? stage.opcoes.map((option: any) => ({
            produtoId: String(option.produtoId),
            acrescimo_centavos: Number(option.acrescimo_centavos || 0),
            ordem: Number(option.ordem || 0),
          })) : [],
        }))
      : [],
  };
};

export const publicProductSummaryDto = (product: Record<string, any>, settings?: Record<string, any> | null, products: Record<string, any>[] = []) => {
  const summary = publicProductDto(product, [], settings, products);
  delete summary.grupos_adicionais;
  delete summary.personalizavel;
  delete summary.quantidade_total_opcoes;
  delete summary.opcoes_disponiveis;
  delete summary.permite_talheres;
  return summary;
};

export const publicStoreProductsDto = (products: Record<string, any>[], globalGroups: Record<string, any>[] = []) =>
  products.map((p) => publicProductDto(p, globalGroups, undefined, products));

export const publicHomeBlockDto = (block: Record<string, any>) => ({
  _id: String(block._id),
  titulo: String(block.titulo || ''),
  subtitulo: String(block.subtitulo || ''),
  descricao: String(block.descricao || ''),
  imagem_desktop: String(block.imagem_desktop || ''),
  imagem_mobile: String(block.imagem_mobile || ''),
  link_destino: String(block.link_destino || ''),
  texto_botao: String(block.texto_botao || ''),
  tipo_bloco: block.tipo_bloco || 'card_promocional',
  posicao_exibicao: block.posicao_exibicao || 'below_hero',
  acao_clique: block.acao_clique || 'nenhuma',
  modal_titulo: String(block.modal_titulo || ''),
  modal_texto_completo: String(block.modal_texto_completo || ''),
  modal_imagem: String(block.modal_imagem || ''),
  modal_cta_texto: String(block.modal_cta_texto || ''),
  modal_cta_link: String(block.modal_cta_link || ''),
  ativo: block.ativo !== false,
  ordem: Number(block.ordem ?? 999),
  abrir_nova_aba: Boolean(block.abrir_nova_aba),
  cor_fundo: String(block.cor_fundo || '#ffffff'),
  cor_texto: String(block.cor_texto || '#000000'),
});

router.get('/status', securityRateLimit({ namespace: 'public-store-status', limit: 180, windowMs: 60_000 }), asyncRoute(async (req, res) => {
  const settings = await StoreSettings.findOne({ tenantId: req.tenant?._id }).select('is_open pausado_manualmente pausado_ate aberto_manualmente_ate abertura_automatica horarios_funcionamento mensagem_fechado').select('preorderEnabled preorderDraft').lean();
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  const now = new Date();
  res.json({ success: true, timezone: req.tenant!.timezone, serverTime: now.toISOString(), statusText: settings ? getStoreStatusDetails({ ...settings, nome_loja: req.tenant!.displayName }, now, req.tenant!.timezone).text : 'Loja ainda nao configurada', is_open: computeIsStoreOpen(settings, now, req.tenant!.timezone), message: settings?.mensagem_fechado || 'Estamos fechados no momento.', preorders: { ...activePreorderSettings(settings), enabled: settings?.preorderEnabled === true, timezone: req.tenant?.timezone || 'America/Sao_Paulo' } });
}));

router.get('/store', securityRateLimit({ namespace: 'public-store', limit: 120, windowMs: 60_000 }), asyncRoute(async (req, res) => {
  const [settingsSnapshot, categories, products, blocks] = await Promise.all([
    StoreSettings.findOne({ tenantId: req.tenant?._id }).select('is_open pausado_manualmente pausado_ate aberto_manualmente_ate nome_loja tagline logo_url capa_url logoShape theme secondaryBanners logisticsOptions tempo_entrega prazo_entrega_modo tempo_preparo_min tempo_preparo_max tempo_deslocamento_min tempo_deslocamento_max whatsapp encomendas_personalizadas sobre_texto instagram_url cep_loja rua_loja numero_loja bairro_loja cidade_loja estado_loja tipo_taxa_entrega delivery_regions_publication delivery_regions_active_count taxa_entrega_fixa taxas_bairros taxa_bairro_padrao bloquear_bairros_nao_atendidos abertura_automatica mensagem_fechado horarios_funcionamento pedido_minimo frete_gratis_acima_de talheres_ativo talheres_valor pagamento_pix pagamento_cartao pagamento_cartao_credito pagamento_cartao_debito pagamento_dinheiro pagamento_vale_alimentacao bandeiras_vale_alimentacao pagamento_vale_refeicao bandeiras_vale_refeicao chave_pix instrucoes_pix banner_ativo banner_texto cupom_global_ativo fidelidade_ativa pontos_por_real valor_ponto_reais').select('preorderEnabled preorderDraft').lean().then((settings) => ({ settings, readAt: new Date() })),
    Category.find({ tenantId: req.tenant?._id }).select('_id nome descricao ordem').sort({ ordem: 1, createdAt: 1 }).lean(),
    Product.find({ tenantId: req.tenant?._id, ativo: { $ne: false } }).select('_id tipo nome descricao preco preco_centavos preco_antigo preco_antigo_centavos imagem esgotado controlar_estoque estoque estoque_minimo categoriaId ativo ordem ordem_categoria destaque selo_destaque promocao pode_resgatar pontos_resgate exclusivo_combo combo_mode combo_preco_base_centavos combo_itens_fixos combo_etapas').select('preorderDraft').sort({ categoriaId: 1, ordem_categoria: 1, createdAt: 1 }).lean(),
    HomeBlock.find({ tenantId: req.tenant?._id, ativo: true }).select('_id titulo subtitulo descricao imagem_desktop imagem_mobile link_destino texto_botao tipo_bloco posicao_exibicao acao_clique modal_titulo modal_texto_completo modal_imagem modal_cta_texto modal_cta_link ativo ordem abrir_nova_aba cor_fundo cor_texto').sort({ posicao_exibicao: 1, ordem: 1 }).lean(),
  ]);
  // Status belongs to the settings snapshot, not to completion of the slower catalog.
  const { settings, readAt } = settingsSnapshot;
  if (settings?.delivery_regions_publication && settings.delivery_regions_active_count == null) {
    settings.delivery_regions_active_count = await DeliveryRegion.countDocuments({ tenantId: req.tenant?._id, publicationId: settings.delivery_regions_publication, active: true });
  }
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.json({
    success: true,
    tenant: { id: req.tenant?._id, slug: req.tenant?.slug, status: req.tenant?.status, timezone: req.tenant?.timezone },
    settings: publicSettingsDto(settings ? { ...settings, timezone: req.tenant?.timezone } : null, readAt),
    categories: categories.map(publicCategoryDto),
    products: products.map((product) => publicProductSummaryDto(product, settings, products)),
    blocks: blocks.map(publicHomeBlockDto),
  });
}));

router.get('/catalog', securityRateLimit({ namespace: 'public-catalog', limit: 120, windowMs: 60_000 }), asyncRoute(async (req, res) => {
  const settings = await StoreSettings.findOne({ tenantId: req.tenant?._id }).select('preorderEnabled preorderDraft').lean();
  const [categories, products] = await Promise.all([
    Category.find({ tenantId: req.tenant?._id }).select('_id nome descricao ordem').sort({ ordem: 1 }).lean(),
    Product.find({ tenantId: req.tenant?._id, ativo: { $ne: false } }).select('_id tipo nome descricao preco preco_centavos preco_antigo preco_antigo_centavos imagem esgotado controlar_estoque estoque estoque_minimo categoriaId ativo ordem ordem_categoria destaque selo_destaque promocao pode_resgatar pontos_resgate exclusivo_combo combo_mode combo_preco_base_centavos combo_itens_fixos combo_etapas').select('preorderDraft').sort({ categoriaId: 1, ordem_categoria: 1 }).lean(),
  ]);
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.json({
    success: true,
    categories: categories.map(publicCategoryDto),
    products: products.map((product) => publicProductSummaryDto(product, settings, products)),
  });
}));

router.get('/products/:productId', securityRateLimit({ namespace: 'public-product-detail', limit: 120, windowMs: 60_000 }), asyncRoute(async (req, res) => {
  const productId = String(req.params.productId || '');
  if (!/^[a-f\d]{24}$/i.test(productId)) {
    return res.status(404).json({ success: false, error: { message: 'Produto nao encontrado' } });
  }

  const product = await Product.findOne({
    _id: productId,
    tenantId: req.tenant?._id,
    ativo: { $ne: false },
  }).lean();

  if (!product) {
    return res.status(404).json({ success: false, error: { message: 'Produto nao encontrado' } });
  }

  const stageIds = product.tipo === 'combo' && Array.isArray(product.combo_etapas)
    ? product.combo_etapas.flatMap((stage: any) =>
        Array.isArray(stage.opcoes) ? stage.opcoes.map((option: any) => String(option.produtoId)) : []
      )
    : [];
  const fixedIds = product.tipo === 'combo' && Array.isArray(product.combo_itens_fixos)
    ? product.combo_itens_fixos.map((item: any) => String(item.produtoId?._id || item.produtoId))
    : [];
  const relatedIds = [...new Set([...stageIds, ...fixedIds])];
  const settings = await StoreSettings.findOne({ tenantId: req.tenant?._id }).select('preorderEnabled preorderDraft').lean();

  const [globalGroups, relatedProducts] = await Promise.all([
    ComplementGroup.find({ tenantId: req.tenant?._id, ativo: { $ne: false } }).sort({ ordem: 1, createdAt: 1 }).lean(),
    relatedIds.length > 0
      ? Product.find({ _id: { $in: relatedIds }, tenantId: req.tenant?._id, ativo: { $ne: false } }).lean()
      : Promise.resolve([]),
  ]);

  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  return res.json({
    success: true,
    product: publicProductDto(product, globalGroups, settings, relatedProducts),
    relatedProducts: relatedProducts.map((related) => publicProductDto(related, globalGroups, settings)),
  });
}));

export default router;
