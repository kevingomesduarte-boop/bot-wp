// ==============================================
// MODELO DE GRUPO
// Define como será salvo cada grupo cadastrado
// ==============================================

export interface Group {
  // 🔑 ID único do grupo
  id: string;

  // 📱 Número do grupo no WhatsApp
  number: string;

  // 📛 Nome do grupo
  name: string;

  // ✅ Se o grupo está ativo para disparo
  active: boolean;

  // 📆 Data em que foi cadastrado
  createdAt: Date;
}
