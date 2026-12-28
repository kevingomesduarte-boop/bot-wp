const fs=require("fs");
const f="src/services/WatermarkService.ts";
let s=fs.readFileSync(f,"utf8");
const alvo=/'📲 WhatsApp do administrador:',\s*BOT_CONFIG\.whatsappLink/;
if(s.includes("Resolvix")){console.log("JA APLICADO")}
else if(!alvo.test(s)){console.log("NAO ACHEI");process.exit(1)}
else{
s=s.replace(alvo,"'📢 *Divulgações Resolvix*',\n      '📞 Contato: (92) 98587-0610',\n      '🔗 https://wa.me/5592985870610'");
fs.writeFileSync(f,s);console.log("CORRIGIDO")}