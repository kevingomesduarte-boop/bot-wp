// ==============================================
// MODELO DE MODELO DE MENSAGEM
// Define como será salvo cada modelo de mensagem
// ==============================================

export interface MessageTemplate {
  // 🔑 ID único da mensagem
  id: string;

  // 🏷️ Nome do modelo (para chamar com /disparar mensagem NOME)
  name: string;

  // 📝 Conteúdo da mensagem
  content: string;

  // 📆 Data em que foi criada
  createdAt: Date;
}
