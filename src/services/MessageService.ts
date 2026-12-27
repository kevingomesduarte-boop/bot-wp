// ==============================================
// SERVIÇO DE MENSAGENS
// Responsável por enviar as mensagens reais pelo WhatsApp
// e agendar a exclusão!
// ==============================================


import { getSchedulerDeleteTime, isUserActive } from '../database/memory.db';
import type { Group } from '../models/Group';
import type { ContentItem } from '../models/ContentItem';
import { WatermarkService } from './WatermarkService';
import { currentTenantId, runWithTenant } from './TenantContext';
import { ContentQueueService } from './ContentQueueService';

// Clientes WhatsApp ativos por tenant
const whatsappClients = new Map<string, any>();

// Chats cuja conversa local será limpa após o último envio do bot.
interface ChatParaLimpar {
  chatId: string;
  dataEnvio: Date;
  tempoParaApagar: number;
}

export interface GroupDeliveryResult {
  name: string;
  number: string;
  success: boolean;
  error?: string;
}

const chatsPorLimparPorTenant = new Map<string, ChatParaLimpar[]>();
const verificadoresPorTenant = new Map<string, NodeJS.Timeout>();

function chatsParaLimpar(): ChatParaLimpar[] {
  const tenantId = currentTenantId();
  let chats = chatsPorLimparPorTenant.get(tenantId);
  if (!chats) {
    chats = [];
    chatsPorLimparPorTenant.set(tenantId, chats);
  }
  return chats;
}

function garantirVerificador(tenantId: string): void {
  if (verificadoresPorTenant.has(tenantId)) return;

  const timer = setInterval(() => {
    void runWithTenant(tenantId, () => MessageService.verificarEApagar()).catch(erro => {
      console.error(`❌ Erro ao verificar mensagens para apagar do tenant ${tenantId}:`, erro);
    });
  }, 60 * 1000);
  verificadoresPorTenant.set(tenantId, timer);
}

export class MessageService {

  // 🤖 RECEBE O CLIENTE WHATSAPP
  public static setClient(cliente: any, tenantId = currentTenantId()): void {
    whatsappClients.set(tenantId, cliente);
  }

  // 📤 ENVIAR MENSAGEM PARA VÁRIOS GRUPOS
  public static async enviarParaGrupos(
    grupos: Group[],
    conteudo: string | ContentItem
  ): Promise<GroupDeliveryResult[]> {

    const whatsappClient = whatsappClients.get(currentTenantId());
    if (!whatsappClient) {
      const error = 'Sessão WhatsApp não conectada.';
      console.error(`❌ ${error} Tenant: ${currentTenantId()}`);
      return grupos.map(grupo => ({
        name: grupo.name,
        number: grupo.number,
        success: false,
        error
      }));
    }

    const texto = typeof conteudo === 'string' ? conteudo : conteudo.content;
    const conteudoComAssinatura = WatermarkService.aplicar(texto);
    const resultados: GroupDeliveryResult[] = [];

    for (let indice = 0; indice < grupos.length; indice++) {
      const grupo = grupos[indice];
      if (!grupo) continue;
      const chatId = /@g\.us$/i.test(grupo.number)
        ? grupo.number
        : `${grupo.number}@g.us`;
      // ⏱️ ATRASO DE 2 SEGUNDOS ENTRE CADA ENVIO (SEGURANÇA!)
      await new Promise(resolver => setTimeout(resolver, 2000));

      const tenantId = currentTenantId();
      if (tenantId !== 'admin' && !isUserActive(tenantId)) {
        console.warn(`Envio interrompido: a licença do cliente ${tenantId} não está ativa.`);
        resultados.push(...grupos.slice(indice).map(grupoPendente => ({
          name: grupoPendente.name,
          number: grupoPendente.number,
          success: false,
          error: 'Envio interrompido: licença do cliente inativa.'
        })));
        break;
      }

      try {
        console.log(`📤 ENVIANDO PARA: ${grupo.name} (${grupo.number})`);
        
        // 🚀 ENVIO REAL PELO WHATSAPP!
        if (typeof conteudo !== 'string' && conteudo.type === 'image') {
          await whatsappClient.sendImage(
              chatId,
              ContentQueueService.caminhoDaMidia(conteudo.mediaFile),
              conteudo.mediaFile,
              conteudoComAssinatura
          );
        } else {
          await whatsappClient.sendText(chatId, conteudoComAssinatura);
        }
        
        // Reinicia o prazo no último envio para não limpar mensagens novas cedo demais.
        const agendamentos = chatsParaLimpar();
        const agendamentoExistente = agendamentos.findIndex(item => item.chatId === chatId);
        if (agendamentoExistente >= 0) agendamentos.splice(agendamentoExistente, 1);
        agendamentos.push({
          chatId,
          dataEnvio: new Date(),
          tempoParaApagar: getSchedulerDeleteTime()
        });
        garantirVerificador(tenantId);
        resultados.push({
          name: grupo.name,
          number: grupo.number,
          success: true
        });

        console.log(`🗓️ Histórico local de ${grupo.name} agendado para limpeza em ${getSchedulerDeleteTime()} minutos.`);

      } catch (erro) {
        console.error(`❌ ERRO AO ENVIAR PARA ${grupo.name}:`, erro);
        resultados.push({
          name: grupo.name,
          number: grupo.number,
          success: false,
          error: erro instanceof Error ? erro.message : String(erro)
        });
      }
    }
    return resultados;
  }

  // ⏰ VERIFICAR E APAGAR AS MENSAGENS AGENDADAS
  public static async verificarEApagar(): Promise<void> {
    const whatsappClient = whatsappClients.get(currentTenantId());
    if (!whatsappClient) {
      console.error(`❌ Não há sessão WhatsApp conectada para ${currentTenantId()}.`);
      return;
    }

    const agora = new Date();
    const chats = chatsParaLimpar();

    for (let i = chats.length - 1; i >= 0; i--) {
      const chat = chats[i];
      if (!chat) continue;

      const tempoDecorrido = (agora.getTime() - chat.dataEnvio.getTime()) / (1000 * 60);
      if (tempoDecorrido < chat.tempoParaApagar) continue;

      try {
        console.log(`🧹 LIMPANDO HISTÓRICO LOCAL DO GRUPO: ${chat.chatId}`);
        const limpou = await whatsappClient.clearChat(chat.chatId, false);
        if (!limpou) {
          throw new Error(`O WhatsApp não confirmou a limpeza do grupo ${chat.chatId}.`);
        }
        chats.splice(i, 1);
      } catch (erro) {
        console.error(`❌ ERRO AO LIMPAR HISTÓRICO LOCAL DO GRUPO ${chat.chatId}:`, erro);
      }
    }

    if (chats.length === 0) {
      const tenantId = currentTenantId();
      const timer = verificadoresPorTenant.get(tenantId);
      if (timer) {
        clearInterval(timer);
        verificadoresPorTenant.delete(tenantId);
      }
    }
  }
}
