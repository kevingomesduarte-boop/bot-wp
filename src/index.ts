// ==============================================
// ARQUIVO DE TIPOS GERAIS
// Aqui ficam todos os tipos, enums e definições
// ==============================================

// 🔄 Tipo de resposta de comando
export type CommandResponse = {
  success: boolean;
  message: string;
};

// ⚙️ Estado do disparo automático
export enum SchedulerStatus {
  STOPPED = 'PARADO',
  RUNNING = 'RODANDO'
}
