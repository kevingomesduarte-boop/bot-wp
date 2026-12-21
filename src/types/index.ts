// ==============================================
// ARQUIVO DE TIPOS GERAIS
// Aqui ficam todos os tipos, enums e definições
// ==============================================

// ==============================================
// 🔄 Tipo de resposta de comando
// Usado para retornar se um comando funcionou ou não
// ==============================================
export type CommandResponse = {
  success: boolean;
  message: string;
};

// ==============================================
// ⏰ Estado do disparo automático
// ==============================================
export enum SchedulerStatus {
  STOPPED = 'PARADO',
  RUNNING = 'RODANDO'
}

// ==============================================
// 👑 Perfis de usuário
// ==============================================
export type UserRole = 'ADMIN' | 'CLIENT';

// ==============================================
// 💬 Tipos de modelo de mensagem
// ==============================================
export type MessageType = 'TEXTO' | 'IMAGEM' | 'VIDEO' | 'AUDIO';

// ==============================================
// 📤 Tipo de mensagem enviada
// ==============================================
export interface SentMessage {
  id: string;
  destinatario: string;
  conteudo: string;
  dataEnvio: Date;
  dataParaApagar?: Date;
}
