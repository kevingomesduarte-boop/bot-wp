// ==============================================
// SERVIÇO DE MENSAGENS
// Responsável por enviar as mensagens reais pelo WPPConnect
// e agendar a exclusão!
// ==============================================


import { getSchedulerDeleteTime, isUserActive } from '../database/memory.db';
import type { Group } from '../models/Group';
import type { ContentItem } from '../models/ContentItem';
import { WatermarkService } from './WatermarkService';
import { currentTenantId } from './TenantContext';
import { ContentQueueService } from './ContentQueueService';

// Variável global para guardar o cliente do WPPConnect
const wppClients = new Map<string, any>();

// 📋 Lista de mensagens enviadas com agendamento de exclusão
interface MensagemEnviada {
  idMensagem: string;
  destinatario: string;
  dataEnvio: Date;
  tempoParaApagar: number;
}

const mensagensPorTenant = new Map<string, MensagemEnviada[]>();

function mensagensParaApagar(): MensagemEnviada[] {
  const tenantId = currentTenantId();
  let mensagens = mensagensPorTenant.get(tenantId);
  if (!mensagens) {
    mensagens = [];
    mensagensPorTenant.set(tenantId, mensagens);
  }
  return mensagens;
}

export class MessageService {

  // 🤖 RECEBE O CLIENTE DO WPPCONNECT
  public static setClient(cliente: any, tenantId = currentTenantId()): void {
    wppClients.set(tenantId, cliente);
  }

  // 📤 ENVIAR MENSAGEM PARA VÁRIOS GRUPOS
  public static async enviarParaGrupos(grupos: Group[], conteudo: string | ContentItem): Promise<void> {

    const wppClient = wppClients.get(currentTenantId());
    if (!wppClient) {
      console.log('❌ Cliente WPPConnect não está conectado!');
      return;
    }

    const texto = typeof conteudo === 'string' ? conteudo : conteudo.content;
    const conteudoComAssinatura = WatermarkService.aplicar(texto);

    for (const grupo of grupos) {
      // ⏱️ ATRASO DE 2 SEGUNDOS ENTRE CADA ENVIO (SEGURANÇA!)
      await new Promise(resolver => setTimeout(resolver, 2000));

      const tenantId = currentTenantId();
      if (tenantId !== 'admin' && !isUserActive(tenantId)) {
        console.warn(`Envio interrompido: a licença do cliente ${tenantId} não está ativa.`);
        return;
      }

      try {
        console.log(`📤 ENVIANDO PARA: ${grupo.name} (${grupo.number})`);
        
        // 🚀 ENVIO REAL PELO WPPCONNECT!
        const resultadoEnvio = typeof conteudo !== 'string' && conteudo.type === 'image'
          ? await wppClient.sendImage(
              grupo.number,
              ContentQueueService.caminhoDaMidia(conteudo.mediaFile),
              conteudo.mediaFile,
              conteudoComAssinatura
            )
          : await wppClient.sendText(grupo.number, conteudoComAssinatura);
        
        // 📌 AGENDAR A EXCLUSÃO DA MENSAGEM
        // Pegamos o ID da mensagem que acabou de ser enviada
        const idMensagem = resultadoEnvio.id;
        
        mensagensParaApagar().push({
          idMensagem: idMensagem,
          destinatario: grupo.number,
          dataEnvio: new Date(),
          tempoParaApagar: getSchedulerDeleteTime()
        });

        console.log(`🗓️ Mensagem agendada para ser apagada em ${getSchedulerDeleteTime()} minutos!`);

      } catch (erro) {
        console.error(`❌ ERRO AO ENVIAR PARA ${grupo.name}:`, erro);
      }
    }
  }

  // ⏰ VERIFICAR E APAGAR AS MENSAGENS AGENDADAS
  public static async verificarEApagar(): Promise<void> {
    const wppClient = wppClients.get(currentTenantId());
    if (!wppClient) {
      console.error(`❌ Não há sessão WhatsApp conectada para ${currentTenantId()}.`);
      return;
    }

    const agora = new Date();
    const mensagens = mensagensParaApagar();

    for (let i = mensagens.length - 1; i >= 0; i--) {
      
      const msg = mensagens[i];
      if (!msg) continue;

      const tempoDecorrido = (agora.getTime() - msg.dataEnvio.getTime()) / (1000 * 60);

      // ✅ Se já passou o tempo definido, apaga!
      if (tempoDecorrido >= msg.tempoParaApagar) {
        
        try {
          console.log(`🗑️ APAGANDO MENSAGEM: ${msg.idMensagem}`);
          
          // 🚀 CHAMA A FUNÇÃO DE APAGAR DO WPPCONNECT
          await wppClient.deleteMessage(msg.destinatario, msg.idMensagem);
          
          // Remove da lista
          mensagens.splice(i, 1);

        } catch (erro) {
          console.error(`❌ ERRO AO APAGAR MENSAGEM:`, erro);
        }
      }
    }
  }
}
