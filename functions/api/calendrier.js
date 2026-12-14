// =====================================================================
//  SMAL & CO · Ancienne API du calendrier (base D1 « CAL », code d'équipe)
//  DÉSACTIVÉE le 14/12/2026 : le calendrier fonctionne avec Supabase.
//  L'ancienne base reste lisible par l'admin via /api/admin (reprise).
//  L'ancien code est dans l'historique Git si besoin.
// =====================================================================
const gone = () => new Response(JSON.stringify({ ok: false, error: 'Ancien calendrier désactivé : utilise /calendrier.' }), {
  status: 410, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});
export const onRequest = gone;
