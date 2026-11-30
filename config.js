// Supabase の接続先（RSSリーダーと同じプロジェクト）。Publishable key は公開して大丈夫な鍵です
window.KAJI_CONFIG = {
  url: "https://xhlaqedydttpnhnydlrx.supabase.co",
  // プッシュ通知の公開鍵（秘密鍵は Supabase の Edge Function secrets にだけある）
  vapidKey: "BNf6shVTRJtEo4DTl3h8hnxaB4o10JnpdOcbQYX84R7hq3UGq5tpvNCbw1x6r383i-MItDSATZ9RjBZXOhLQfwY",
  anonKey: "sb_publishable_mECwpSqPCCNvXe4LJgSa3g_chJOU91-",
};
