/** Language names people use, mapped to the ISO-639-1 codes providers want. Pure. */

/**
 * A language name or code → ISO-639-1, or undefined when unknown. The user
 * says "Kannada"; TMDB wants "kn". Vendor-neutral, so any provider that
 * filters by language can use it.
 */
export function languageCode(value?: string): string | undefined {
  if (!value) return undefined;
  const v = value.trim().toLowerCase();
  if (/^[a-z]{2}$/.test(v)) return v;
  const names: Record<string, string> = {
    kannada: 'kn', sandalwood: 'kn', hindi: 'hi', bollywood: 'hi', tamil: 'ta', kollywood: 'ta',
    telugu: 'te', tollywood: 'te', malayalam: 'ml', mollywood: 'ml', marathi: 'mr', bengali: 'bn',
    bangla: 'bn', gujarati: 'gu', punjabi: 'pa', odia: 'or', english: 'en', hollywood: 'en',
    korean: 'ko', 'k-drama': 'ko', kdrama: 'ko', japanese: 'ja', anime: 'ja', chinese: 'zh',
    mandarin: 'zh', cantonese: 'cn', spanish: 'es', french: 'fr', german: 'de', italian: 'it',
    portuguese: 'pt', turkish: 'tr', russian: 'ru', arabic: 'ar', thai: 'th', indonesian: 'id',
  };
  return names[v];
}
