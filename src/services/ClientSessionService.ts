import { users, updateUser, setSchedulerStatus } from '../database/memory.db';
import { BOT_CONFIG } from '../config/bot.config';
import { MessageService } from './MessageService';
import { runWithTenant } from './TenantContext';
import { SchedulerService } from './SchedulerService';
import { SchedulerStatus } from '../types';
import { WhatsAppSession } from './WhatsAppSessionService';

type ClientMessageHandler = (client: any, message: any, tenantId: string) => Promise<void>;

const conexoes = new Map<string, Promise<void>>();
let handler: ClientMessageHandler | null = null;
let verificadorExpiracao: NodeJS.Timeout | null = null;
const expiracoesProcessadas = new Set<string>();

function nomeSessao(numero: string): string {
  return `cliente-${numero.replace(/\D/g, '')}`;
}

export class ClientSessionService {
  public static setMessageHandler(messageHandler: ClientMessageHandler): void {
    handler = messageHandler;
  }

  public static async parear(numero: string, adminClient: any, adminChatId: string): Promise<string> {
    const numeroNormalizado = numero.replace(/\D/g, '');
    if (numeroNormalizado.length < 8 || numeroNormalizado.length > 15) {
      return '❌ Número inválido. Informe o DDI e o número do cliente, apenas com dígitos.';
    }
    const user = users.find(item => item.number.replace(/\D/g, '') === numeroNormalizado);
    if (!user || (!user.activationKeyHash && !user.activated) || !user.expirationDate) {
      return '❌ Cliente sem cadastro de ativação válido. Cadastre com /cadastrarusuario NUMERO DIAS.';
    }
    if (user.expirationDate.getTime() <= Date.now()) {
      return '⏰ A validade desse cadastro já expirou. Renove com /renovarusuario NUMERO DIAS.';
    }
    if (conexoes.has(numeroNormalizado)) {
      return '⏳ O pareamento ou a conexão desse cliente já está em andamento.';
    }

    const sessionName = nomeSessao(numeroNormalizado);
    updateUser(numeroNormalizado, { sessionName });
    this.iniciarConexao(numeroNormalizado, sessionName, adminClient, adminChatId);

    return [
      '📲 *Pareamento iniciado*',
      '',
      `👤 Cliente: ${numeroNormalizado}`,
      'O código oficial do WhatsApp será enviado aqui quando estiver pronto.',
      'O cliente deve inseri-lo em WhatsApp → Aparelhos conectados → Conectar aparelho → Conectar com número de telefone.',
      'Depois de conectar, envie /key CHAVE no chat consigo mesmo.'
    ].join('\n');
  }

  public static restaurarSessoes(adminClient: any): void {
    if (!handler) throw new Error('O handler de mensagens dos clientes não foi configurado.');

    for (const user of users) {
      if (
        user.role === 'CLIENT' &&
        user.sessionName &&
        user.expirationDate &&
        user.expirationDate.getTime() > Date.now() &&
        (user.activationKeyHash || user.activated)
      ) {
        const chatId = BOT_CONFIG.adminNumber.includes('@')
          ? BOT_CONFIG.adminNumber
: `${BOT_CONFIG.adminNumber.replace(/^(55\d{2})9(\d{8})$/, '$1$2')}@c.us`;
        this.iniciarConexao(
          user.number,
          user.sessionName,
          adminClient,
          chatId
        );
      }
    }

    if (verificadorExpiracao === null) {
      verificadorExpiracao = setInterval(() => this.pararAgendamentosExpirados(), 60 * 1000);
    }
  }

  private static iniciarConexao(
    numero: string,
    sessionName: string,
    adminClient: any,
    adminChatId: string
  ): void {
    if (!handler) throw new Error('O handler de mensagens dos clientes não foi configurado.');
    const numeroNormalizado = numero.replace(/\D/g, '');

    const promise = (async () => {
      const client = await WhatsAppSession.create({
        sessionName,
        phoneNumber: numero,
        onPairingCode: async (code) => { ((this as any).pareando ??= new Set()).add(numero);
          const texto = [
            '🔐 *Código de pareamento do WhatsApp*',
            '',
            `👤 Cliente: ${numero}`,
            `📲 Código: *${code}*`,
            '',
            'Este código é usado somente para conectar a conta no WhatsApp. A key do cliente é validada depois pelo comando /key.'
          ].join('\n');
          await adminClient.sendText(adminChatId, texto);
          console.log(`Código de pareamento enviado ao administrador para o cliente ${numero}.`);
        },
        onPairingError: async () => {
          await adminClient.sendText(
            adminChatId,
            `❌ Não foi possível gerar o código de pareamento do cliente ${numero}. Confira os logs e tente novamente.`
          );
        },
        onFatalError: async (error) => {
          conexoes.delete(numeroNormalizado);
          console.error(`❌ Sessão do cliente ${numero} precisa ser pareada novamente:`, error);
          await adminClient.sendText(
            adminChatId,
            `❌ A sessão do cliente ${numero} foi desconectada. Será necessário pareá-la novamente.`
          );
        }
      });
      MessageService.setClient(client, numero);
      client.onAnyMessage(async (message: any) => {
        await runWithTenant(numero, () => handler!(client, message, numero));
      });
      await client.waitUntilOpen(); if ((this as any).pareando?.delete(numero)) await adminClient.sendText(adminChatId, `✅ Pareamento concluído! Cliente: ${numero}`).catch(() => {});
      (this as any).tentativas?.delete(numero);
      void runWithTenant(numero, () => SchedulerService.restaurar()).catch(erro => {
        console.error(`❌ Não foi possível restaurar o agendamento do cliente ${numero}:`, erro);
      });
    })();

    conexoes.set(numero, promise);
    void promise.catch(async (erro) => {
      conexoes.delete(numero);
      if (String(erro).includes("QR refs attempts ended")) {
        const tentativas = ((this as any).tentativas ??= new Map());
        const n = (tentativas.get(numero) ?? 0) + 1;
        if (n < 10) {
          tentativas.set(numero, n);
          this.iniciarConexao(numero, sessionName, adminClient, adminChatId);
          return;
        }
        tentativas.delete(numero);
      }
      console.error(`❌ Erro na sessão do cliente ${numero}:`, erro);
      await adminClient.sendText(
        adminChatId,
        `❌ Não foi possível conectar a sessão do cliente ${numero}. Verifique os logs do bot e tente /parear novamente.`
      );
    });
  }

  private static pararAgendamentosExpirados(): void {
    for (const user of users) {
      if (
        user.role === 'CLIENT' &&
        user.activated &&
        user.expirationDate &&
        user.expirationDate.getTime() <= Date.now() &&
        !expiracoesProcessadas.has(user.number)
      ) {
        expiracoesProcessadas.add(user.number);
        void runWithTenant(user.number, () => {
          SchedulerService.parar(false);
          setSchedulerStatus(SchedulerStatus.STOPPED);
        });
        console.log(`⏰ A validade do cliente ${user.number} expirou.`);
      } else if (
        user.role === 'CLIENT' &&
        user.expirationDate &&
        user.expirationDate.getTime() > Date.now()
      ) {
        expiracoesProcessadas.delete(user.number);
      }
    }
  }
}
