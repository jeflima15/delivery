import { useTenantTimezone } from './tenant-admin/TenantAdminContext';
import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom';
import { X, MapPin, CreditCard, Star, ChevronDown, CheckCircle, Package, Bike, Store, Info, Check, Receipt, UtensilsCrossed } from 'lucide-react';
import { cn } from '../lib/utils';
import { paymentMethodLabel } from '../lib/paymentMethods';
import ComboComposition from './ComboComposition';
import PreorderSummary from './PreorderSummary';
import { formatWhatsAppLink } from '../lib/formatters';
import { getOrderDisplayNumber } from '../lib/orderReference';
import { getOrderStatusLabel } from '../lib/orderStatus';

type CancellationStockItem = {
  productId?: string;
  productName?: string;
  returnedQuantity?: number;
  lostQuantity?: number;
  pendingQuantity?: number;
};

interface OrderDetailsModalProps {
  isOpen: boolean;
  onClose: () => void;
  order: any;
  perspective?: 'customer' | 'admin';
  onSubmitReview?: (payload: { score: number; comment: string }) => Promise<any>;
}

export default function OrderDetailsModal({ isOpen, onClose, order, perspective = 'customer', onSubmitReview }: OrderDetailsModalProps) {
  const tenantTimezone = useTenantTimezone();
  const timeZone = perspective === 'admin' ? tenantTimezone : undefined;
  const [showHistory, setShowHistory] = useState(false);
  const [reviewScoreInput, setReviewScoreInput] = useState(0);
  const [reviewCommentInput, setReviewCommentInput] = useState('');
  const [reviewSubmitting, setReviewSubmitting] = useState(false);
  const [reviewError, setReviewError] = useState('');
  const [submittedReview, setSubmittedReview] = useState<any>(null);

  useEffect(() => {
    if (isOpen) document.body.style.overflow = 'hidden';
    else {
        document.body.style.overflow = '';
        setShowHistory(false);
    }
    return () => { document.body.style.overflow = ''; };
  }, [isOpen]);

  useEffect(() => {
    if (order?.review) {
      setSubmittedReview(order.review);
    } else {
      setSubmittedReview(null);
    }
    setReviewScoreInput(0);
    setReviewCommentInput('');
    setReviewError('');
  }, [isOpen, order?._id, order?.id]);

  if (!isOpen || !order) return null;

  const orderNumber = getOrderDisplayNumber(order);
  const isDineIn = order.tipo_entrega === 'dine_in' || order.tipo_entrega === 'local';
  const isPickup = order.tipo_entrega === 'pickup' || order.tipo_entrega === 'retirada';
  const deliveryTimeMin = order.prazo_entrega_min ?? order.deliveryTimeMin;
  const deliveryTimeMax = order.prazo_entrega_max ?? order.deliveryTimeMax;
  const deliveryEstimate = deliveryTimeMin == null ? '' : deliveryTimeMax != null && deliveryTimeMax !== deliveryTimeMin
    ? `${deliveryTimeMin}-${deliveryTimeMax} min`
    : `${deliveryTimeMin} min`;
  const addressStr = isDineIn ? 'Comer no Local (Mesa / Salão)' : isPickup ? 'Retirada na Loja (Balcão)' : (order.cliente?.endereco || order.endereco || 'Endereço não informado');
  
  const parts = addressStr.split(',').map((s: string) => s?.trim());
  const rua = parts[0] || addressStr;
  const numero = parts.length > 1 ? parts[1].split('-')[0]?.trim() : '';
  const bairro = parts.length > 2 ? parts[2] : '';

  const points = Math.floor(order.total || 0);
  const subtotal = (order.total || 0) - (order.frete || 0) + (order.desconto_cupom || 0);

  const formatTime = (date: any) => {
    if (!date) return '';
    return new Date(date).toLocaleTimeString('pt-BR', { timeZone, hour: '2-digit', minute: '2-digit' });
  };

  const formatDateShort = (date: any) => {
    if (!date) return '';
    return new Intl.DateTimeFormat('pt-BR', {
      timeZone, day: 'numeric', month: 'short', year: 'numeric',
    }).format(new Date(date)).replaceAll('.', '');
  };

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'Pendente': return Receipt;
      case 'Preparando': return Package;
      case 'Pronto': return isDineIn ? UtensilsCrossed : Store;
      case 'Saiu para Entrega': return isDineIn ? UtensilsCrossed : isPickup ? Store : Bike;
      case 'Entregue': return Check;
      case 'Cancelado': return Info;
      default: return CheckCircle;
    }
  };

  const history = order.historico_status || [];
  const customerPhone = String(order.customer?.phone || order.cliente?.telefone || '').replace(/\D/g, '');
  const review = submittedReview || order.avaliacao || order.review || null;
  const reviewScore = Number(review?.nota ?? review?.rating ?? order.nota_avaliacao ?? 0);
  const reviewComment = String(review?.comentario ?? review?.comment ?? order.comentario_avaliacao ?? '').trim();
  const hasReview = (Number.isFinite(reviewScore) && reviewScore > 0) || Boolean(reviewComment);
  const canReview = perspective === 'customer' && Boolean(order.canReview) && !hasReview;
  const reviewDeadline = order.reviewDeadlineAt ? new Date(order.reviewDeadlineAt) : null;

  const submitReview = async () => {
    if (!onSubmitReview || reviewScoreInput < 1) {
      setReviewError('Selecione de 1 a 5 estrelas para avaliar.');
      return;
    }
    setReviewSubmitting(true);
    setReviewError('');
    try {
      const response = await onSubmitReview({ score: reviewScoreInput, comment: reviewCommentInput.trim() });
      setSubmittedReview(response?.review || response?.avaliacao || { score: reviewScoreInput, comment: reviewCommentInput.trim() });
    } catch (error) {
      setReviewError(error instanceof Error ? error.message : 'Não foi possível enviar sua avaliação.');
    } finally {
      setReviewSubmitting(false);
    }
  };

  const handleWhatsAppClick = () => {
    if (perspective === 'admin') {
      if (!customerPhone) return;

      const customerName = order.customer?.name || order.cliente?.nome || 'cliente';
      const message = `Olá, ${customerName}! Estamos entrando em contato sobre o seu pedido #${orderNumber}.`;
      window.open(formatWhatsAppLink(customerPhone, message), '_blank', 'noopener,noreferrer');
      return;
    }

    const nome = (order.customer?.name || order.cliente?.nome || '').toUpperCase();
    const numeroPedido = orderNumber;
    const dataObj = new Date(order.createdAt || order.data);
    
    // Segunda 02/06
    const diaSemana = dataObj.toLocaleDateString('pt-BR', { weekday: 'long' });
    const diaMes = dataObj.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
    const hora = dataObj.toLocaleTimeString('pt-BR', { timeZone, hour: '2-digit', minute: '2-digit' });
    
    const saudacao = diaSemana.charAt(0).toUpperCase() + diaSemana.slice(1);
    const mensagem = `Olá, meu nome é *${nome}* e gostaria de saber informações sobre meu pedido de número *${numeroPedido}* feito ${saudacao} ${diaMes} às ${hora}`;
    const storeWhatsapp = order.loja_whatsapp || '';

    if (!storeWhatsapp) {
      alert('Número do estabelecimento não configurado no painel administrativo.');
      return;
    }
    
    window.open(formatWhatsAppLink(storeWhatsapp, mensagem), '_blank', 'noopener,noreferrer');
  };

  return ReactDOM.createPortal(
    <div className="fixed inset-0 z-[9999] flex justify-center bg-black/60 sm:p-4 animate-in fade-in duration-200">
      <div className="w-full sm:max-w-[500px] bg-white flex flex-col h-[100dvh] sm:h-auto sm:max-h-[90vh] sm:rounded-2xl shadow-xl animate-in slide-in-from-bottom-5 sm:zoom-in-95 duration-300 overflow-hidden">
        
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-[18px] border-b border-gray-100 bg-white flex-shrink-0 z-10">
          <h2 className="text-[17px] font-bold text-[#444] tracking-tight">Detalhes do pedido</h2>
          <button 
            onClick={onClose}
            className="w-8 h-8 flex items-center justify-center bg-gray-50 hover:bg-gray-100 text-gray-500 rounded-full transition-colors font-bold"
          >
            <X className="w-[18px] h-[18px]" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="overflow-y-auto flex-1 p-5 sm:p-6 pb-24 sm:pb-6 scrollbar-none content-area bg-white">
          {perspective === 'admin' && order.status === 'Cancelado' && order.cancellation && (
            <section aria-label="Estoque no cancelamento" className="mb-5 rounded-lg border border-gray-200 p-3 text-sm text-gray-700">
              <h3 className="font-bold">Estoque no cancelamento</h3>
              {order.cancellation.items?.length > 0 ? (
                <ul className="mt-3 space-y-3">
                  {order.cancellation.items.map((item: CancellationStockItem, index: number) => (
                    <li key={item.productId || index} className="rounded-lg bg-gray-50 p-3">
                      <p className="font-semibold">{item.productName || 'Produto sem nome registrado'}</p>
                      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                        <dt>Devolvido ao estoque</dt><dd className="text-right">{item.returnedQuantity ?? 'Não registrado'}</dd>
                        <dt>Registrado como perda</dt><dd className="text-right">{item.lostQuantity ?? 'Não registrado'}</dd>
                        {item.pendingQuantity != null && <><dt>Pendente de revisão</dt><dd className="text-right">{item.pendingQuantity}</dd></>}
                      </dl>
                      {Number(item.pendingQuantity || 0) > 0 && <p className="mt-2 text-xs text-amber-800">Confira o cadastro deste produto antes de ajustar o estoque manualmente.</p>}
                    </li>
                  ))}
                </ul>
              ) : <p className="mt-2 text-xs">Não há quantidades de estoque detalhadas neste cancelamento.</p>}
            </section>
          )}
          {order.preorder && <PreorderSummary preorder={order.preorder} totalCents={order.totalCents ?? order.total_centavos ?? Math.round(order.total * 100)} paidCents={order.paidCents ?? Number(order.paid_amount_cents || 0) - Number(order.refunded_amount_cents || 0)} cancelled={order.status === 'Cancelado'} />}
          {order.preorder && <div className="mb-5 mt-2 flex items-start gap-3 rounded-xl border store-border-soft store-bg-soft p-3"><MapPin className="mt-0.5 h-4 w-4 shrink-0 store-text-primary" /><div><p className="text-sm font-bold text-slate-900">{isPickup ? 'Retirada na loja' : isDineIn ? 'Consumo no local' : 'Entrega no endereço'}</p>{!isPickup && !isDineIn && <p className="mt-0.5 text-xs leading-5 text-slate-600">{addressStr}</p>}</div></div>}
           
           {perspective === 'admin' ? (
             <div className="mb-6 flex items-start gap-3 rounded-xl border border-gray-100 p-4 shadow-sm">
               <Star className={cn('h-5 w-5 shrink-0', hasReview ? 'fill-amber-400 text-amber-400' : 'text-gray-300')} />
               <div className="min-w-0">
                 <h4 className="text-[14px] font-bold text-[#444]">Avaliação do cliente</h4>
                 {hasReview ? (
                   <>
                     {reviewScore > 0 && <p className="mt-1 text-[13px] font-semibold text-gray-700">{reviewScore.toLocaleString('pt-BR')} de 5</p>}
                     {reviewComment && <p className="mt-1 whitespace-pre-wrap text-[12px] leading-relaxed text-gray-500">{reviewComment}</p>}
                   </>
                 ) : (
                   <p className="mt-[2px] text-[12px] text-gray-500">Nenhuma avaliação registrada para este pedido.</p>
                 )}
               </div>
             </div>
           ) : order.status === 'Entregue' ? (
             <div className="mb-6 flex items-start gap-3 rounded-xl border border-gray-100 p-4 shadow-sm">
               <Star className={cn('h-5 w-5 shrink-0', hasReview ? 'fill-amber-400 text-amber-400' : 'text-gray-300')} />
               <div className="min-w-0 flex-1">
                 {hasReview ? (
                   <>
                     <h4 className="text-[14px] font-bold text-[#444]">Sua avaliação</h4>
                     <div className="mt-2 flex gap-1" aria-label={`Avaliação: ${reviewScore} de 5 estrelas`}>
                       {[1, 2, 3, 4, 5].map((score) => <Star key={score} className={cn('h-5 w-5', score <= reviewScore ? 'fill-amber-400 text-amber-400' : 'text-gray-200')} />)}
                     </div>
                     {reviewComment && <p className="mt-2 whitespace-pre-wrap text-[12px] leading-relaxed text-gray-500">{reviewComment}</p>}
                     <p className="mt-2 text-[11px] font-medium text-emerald-600">Avaliação enviada. Obrigado!</p>
                   </>
                 ) : canReview ? (
                   <>
                     <h4 className="text-[14px] font-bold text-[#444]">Como foi seu pedido?</h4>
                     <p className="mt-1 text-[12px] text-gray-500">Sua opinião ajuda a loja a melhorar.</p>
                     <div className="mt-3 flex gap-1" role="group" aria-label="Nota do pedido">
                       {[1, 2, 3, 4, 5].map((score) => (
                         <button key={score} type="button" onClick={() => { setReviewScoreInput(score); setReviewError(''); }} aria-label={`${score} estrela${score > 1 ? 's' : ''}`} className="rounded p-0.5 focus:outline-none focus:ring-2 focus:ring-emerald-300">
                           <Star className={cn('h-7 w-7 transition-colors', score <= reviewScoreInput ? 'fill-amber-400 text-amber-400' : 'text-gray-300')} />
                         </button>
                       ))}
                     </div>
                     <textarea value={reviewCommentInput} onChange={(event) => setReviewCommentInput(event.target.value.slice(0, 1000))} rows={3} placeholder="Conte como foi sua experiência (opcional)" className="mt-3 w-full resize-none rounded-lg border border-gray-200 p-3 text-[13px] outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100" />
                     <div className="mt-1 flex items-center justify-between gap-3"><span className="text-[10px] text-gray-400">{reviewCommentInput.length}/1000</span>{reviewDeadline && <span className="text-[10px] text-gray-400">Até {reviewDeadline.toLocaleDateString('pt-BR')}</span>}</div>
                     {reviewError && <p role="alert" className="mt-2 text-[12px] text-red-600">{reviewError}</p>}
                     <button type="button" onClick={submitReview} disabled={reviewSubmitting || reviewScoreInput < 1} className="mt-3 h-10 w-full rounded-lg store-bg-primary store-text-on-primary text-[13px] font-bold disabled:cursor-not-allowed disabled:opacity-50">{reviewSubmitting ? 'Enviando...' : 'Enviar avaliação'}</button>
                   </>
                 ) : (
                   <>
                     <h4 className="text-[14px] font-bold text-[#444]">{order.status === 'Cancelado' ? 'Pedido não avaliável' : 'Prazo de avaliação finalizado'}</h4>
                     <p className="mt-[2px] text-[12px] text-gray-500">{order.status === 'Cancelado' ? 'Pedidos cancelados não podem ser avaliados.' : reviewDeadline ? `O prazo para avaliar terminou em ${reviewDeadline.toLocaleDateString('pt-BR')}.` : 'A avaliação fica disponível após a entrega.'}</p>
                   </>
                 )}
               </div>
             </div>
           ) : null}

           {/* Timeline Accordion */}
           <div className="mb-6">
             <button 
               onClick={() => setShowHistory(!showHistory)}
               className="w-full flex items-center justify-between py-2 transition-colors group"
             >
                 <div className="flex items-center gap-3">
                   <div className={cn(
                     "w-2.5 h-2.5 rounded-full flex-shrink-0",
                     order.status === 'Entregue' ? 'bg-emerald-500' : 'bg-gray-400'
                   )} />
                   <span className="text-[14px] font-bold text-[#444]">
                     {getOrderStatusLabel(order.status || 'Pendente', order.tipo_entrega)}
                   </span>
                 </div>
                 <ChevronDown className={cn("w-[18px] h-[18px] store-text-primary transition-transform duration-300", showHistory && "rotate-180")} strokeWidth={3} />
             </button>

             {showHistory && (
               <div className="pt-5 pb-2 animate-in fade-in slide-in-from-top-2 duration-300">
                  <div className="relative space-y-7 ml-[13px]">
                    <div className="absolute left-[-8px] top-4 bottom-4 w-[2px] border-l-[2px] border-dashed store-border-primary" />
                    
                    {(history.length > 0 ? history : [{ status: order.status || 'Pendente', data: order.createdAt || order.data }]).map((h: any, idx: number) => {
                       const Icon = getStatusIcon(h.status);
                       
                       return (
                         <div key={idx} className="relative flex items-start gap-4">
                            <div className="relative z-10 w-9 h-9 -ml-[21px] rounded-full flex items-center justify-center bg-white border-[2px] store-border-primary store-text-primary">
                               <Icon className="w-[18px] h-[18px]" strokeWidth={2.5} />
                            </div>
                            <div className="flex-1 -mt-[2px]">
                               <p className="text-[14px] font-bold text-[#444]">
                                 {getOrderStatusLabel(h.status, order.tipo_entrega)}
                               </p>
                               <p className="text-[12px] text-gray-500 font-medium tracking-tight mt-[1px]">
                                 {formatDateShort(h.data)}, {formatTime(h.data)}
                               </p>
                            </div>
                         </div>
                       );
                    })}

                    {/* Final Concluído Item (Static in B3X timeline if Delivered) */}
                    {order.status === 'Entregue' && (
                       <div className="relative flex items-start gap-4">
                            <div className="relative z-10 w-9 h-9 -ml-[21px] rounded-full flex items-center justify-center bg-white border-[2px] store-border-primary store-text-primary">
                               <CheckCircle className="w-[18px] h-[18px]" strokeWidth={2.5} />
                            </div>
                            <div className="flex-1 -mt-[2px]">
                               <p className="text-[14px] font-bold text-[#444]">Pedido concluído</p>
                               <p className="text-[12px] text-gray-500 font-medium tracking-tight mt-[1px]">
                                 {formatDateShort(history[history.length-1]?.data)}, {formatTime(history[history.length-1]?.data)}
                               </p>
                            </div>
                       </div>
                    )}
                  </div>
               </div>
             )}
           </div>

           <div className="w-full border-t border-dashed border-gray-200 mb-6"></div>

           {/* Pedido Details */}
           <div className="mb-6">
             <h3 className="font-bold text-[#444] text-[15px] mb-4">Pedido N° {orderNumber}</h3>
             
             <div className="space-y-4">
               {order.itens?.map((item: any, idx: number) => (
                 <div key={idx} className="flex justify-between items-start gap-3">
                   <div className="flex gap-3">
                     <span className="border border-gray-200 text-gray-600 px-[6px] py-[2px] rounded text-[12px] font-bold h-fit min-w-[28px] text-center">{item.quantidade}x</span>
                     <div className="mt-[-1px]">
                       <span className="text-[14px] text-gray-700 font-bold block leading-snug">{item.produtoId?.nome || item.nome || 'Produto'}</span>
                       {item.tipo_item === 'combo' && <ComboComposition stages={item.combo_snapshot?.etapas} items={item.combo_snapshot?.items} className="mt-1" />}
                       {item.opcoes_escolhidas?.length > 0 && (
                         <p className="text-[12px] text-gray-500 mt-[2px] leading-relaxed">
                           {item.opcoes_escolhidas.map((o: any) => o.opcao).join(', ')}
                         </p>
                       )}
                     </div>
                   </div>
                   <span className="text-gray-700 font-medium text-[14px] whitespace-nowrap mt-[-1px]">R$ {(item.subtotal || 0).toFixed(2).replace('.', ',')}</span>
                 </div>
               ))}
             </div>
           </div>

           <div className="w-full border-t border-dashed border-gray-200 mb-4"></div>

           {/* Financials */}
           <div className="space-y-[10px] mb-4">
             <div className="flex justify-between text-gray-500 text-[13px]">
               <span>Subtotal</span>
               <span>R$ {subtotal.toFixed(2).replace('.', ',')}</span>
             </div>
             <div className="flex justify-between text-gray-500 text-[13px]">
               <span>Taxa de entrega</span>
               <span>R$ {(order.frete || 0).toFixed(2).replace('.', ',')}</span>
             </div>
             {deliveryEstimate && (
               <div className="flex justify-between text-gray-500 text-[13px]">
                 <span>{isPickup || isDineIn ? 'Preparo informado' : 'Previsão informada'}</span>
                 <span>{deliveryEstimate}</span>
               </div>
             )}
             {(order.talheres_valor_centavos > 0 || order.talheres) && (
               <div className="flex justify-between text-gray-500 text-[13px]">
                 <span>Talheres descartáveis</span>
                 <span>
                   {order.talheres_valor_centavos > 0
                     ? `R$ ${(order.talheres_valor_centavos / 100).toFixed(2).replace('.', ',')}`
                     : 'Grátis'}
                 </span>
               </div>
             )}
             {order.desconto_cupom > 0 && (
               <div className="flex justify-between text-emerald-600 text-[13px]">
                 <span>Desconto Cupom</span>
                 <span>- R$ {order.desconto_cupom.toFixed(2).replace('.', ',')}</span>
               </div>
             )}
             <div className="flex justify-between font-bold text-[#444] text-[16px] pt-1">
               <span>Total</span>
               <span>R$ {order.total?.toFixed(2).replace('.', ',')}</span>
             </div>
           </div>

           <div className="w-full border-t border-dashed border-gray-200 mb-4"></div>

           <div className="flex justify-between store-text-primary text-[13px] mb-4">
             <span>Pontuação deste pedido</span>
             <span className="font-bold">{points} pontos</span>
           </div>

           <div className="w-full border-t border-dashed border-gray-200 mb-6"></div>

           {/* Entrega Info */}
           <div className="space-y-4 mb-6">
              <h3 className="font-bold text-[15px] text-[#444]">Informações para entrega</h3>
              <div className="flex gap-[14px] items-start mt-4">
                <div className="pt-1"><UserIcon className="w-5 h-5 text-gray-400" /></div>
                <div>
                   <p className="text-[#444] text-[14px] mb-[2px] uppercase">{order.customer?.name || order.cliente?.nome}</p>
                   <p className="text-gray-500 text-[13px]">{order.customer?.phone || order.cliente?.telefone}</p>
                </div>
              </div>
              <div className="flex gap-[14px] items-start mt-4">
                <div className="pt-1"><MapPin className="w-5 h-5 text-gray-400" /></div>
                <div>
                   <p className="text-[14px] text-[#444] leading-relaxed uppercase">
                     {rua}{numero ? `, ${numero}` : ''}<br/>
                     {bairro ? <span className="block text-gray-500 text-[13px] mt-[2px]">{bairro}</span> : null}
                   </p>
                </div>
              </div>
           </div>
           
           <div className="w-full border-t border-dashed border-gray-200 mb-6"></div>

           {/* Pagamento */}
           <div className="mb-2">
              <h3 className="font-bold text-[15px] text-[#444] mb-4">Pagamento</h3>
              <div className="flex gap-[14px] items-start">
                <div className="pt-0.5"><CreditCard className="w-5 h-5 text-gray-400" /></div>
                <div className="text-[14px] text-[#444] font-bold uppercase">
                  {paymentMethodLabel(order.metodo_pagamento)}
                </div>
              </div>
           </div>
        </div>

        {/* Footer */}
        {(perspective !== 'admin' || customerPhone) && <div className="p-4 bg-white border-t border-gray-100 flex-shrink-0">
           <button 
             onClick={handleWhatsAppClick}
             className="w-full store-bg-primary store-bg-primary-hover store-bg-primary-active store-text-on-primary font-bold py-[14px] rounded-lg transition-all text-[13px] uppercase flex items-center justify-center gap-2 shadow-sm"
           >
              {perspective === 'admin' ? 'FALAR COM O CLIENTE' : 'FALAR COM O ESTABELECIMENTO'}
           </button>
        </div>}
      </div>
    </div>,
    document.body
  );
}

const UserIcon = (props: any) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
