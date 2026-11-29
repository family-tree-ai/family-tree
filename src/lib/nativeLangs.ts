/**
 * Languages a person's native name (the "*He" name fields) can be written in.
 * One list in Latin alphabetical order: [code, English name, the language's own name, writing direction].
 * Each option reads "Hebrew - עברית"; typing the first letters in the list jumps to a language.
 * A person without `nativeLang` has a Hebrew native name (that is what those fields always held before).
 */
export const NATIVE_LANGS: [code: string, english: string, own: string, dir?: 'rtl'][] = [
  ['sq', 'Albanian', 'Shqip'], ['am', 'Amharic', 'አማርኛ'], ['ar', 'Arabic', 'العربية', 'rtl'], ['arc', 'Aramaic', 'ܐܪܡܝܐ', 'rtl'], ['hy', 'Armenian', 'Հայերեն'],
  ['az', 'Azerbaijani', 'Azərbaycanca'], ['be', 'Belarusian', 'Беларуская'], ['bn', 'Bengali', 'বাংলা'], ['ber', 'Berber (Tamazight)', 'ⵜⴰⵎⴰⵣⵉⵖⵜ'], ['bs', 'Bosnian', 'Bosanski'],
  ['bhh', 'Bukhori', 'Бухорӣ'], ['bg', 'Bulgarian', 'Български'], ['ca', 'Catalan', 'Català'], ['zh', 'Chinese', '中文'], ['hr', 'Croatian', 'Hrvatski'],
  ['cs', 'Czech', 'Čeština'], ['da', 'Danish', 'Dansk'], ['nl', 'Dutch', 'Nederlands'], ['en', 'English', 'English'], ['et', 'Estonian', 'Eesti'],
  ['fi', 'Finnish', 'Suomi'], ['fr', 'French', 'Français'], ['ka', 'Georgian', 'ქართული'], ['de', 'German', 'Deutsch'], ['el', 'Greek', 'Ελληνικά'],
  ['gu', 'Gujarati', 'ગુજરાતી'], ['he', 'Hebrew', 'עברית', 'rtl'], ['hi', 'Hindi', 'हिन्दी'], ['hu', 'Hungarian', 'Magyar'], ['is', 'Icelandic', 'Íslenska'],
  ['id', 'Indonesian', 'Bahasa Indonesia'], ['it', 'Italian', 'Italiano'], ['ja', 'Japanese', '日本語'], ['jrb', 'Judeo-Arabic', 'ערבית יהודית', 'rtl'], ['jpr', 'Judeo-Persian', 'פארסי יהודי', 'rtl'],
  ['jdt', 'Juhuri (Judeo-Tat)', 'Жугьури'], ['kk', 'Kazakh', 'Қазақша'], ['km', 'Khmer', 'ខ្មែរ'], ['ko', 'Korean', '한국어'], ['ku', 'Kurdish', 'Kurdî'],
  ['lad', 'Ladino', 'לאדינו', 'rtl'], ['lv', 'Latvian', 'Latviešu'], ['lt', 'Lithuanian', 'Lietuvių'], ['mk', 'Macedonian', 'Македонски'], ['ms', 'Malay', 'Bahasa Melayu'],
  ['mr', 'Marathi', 'मराठी'], ['mn', 'Mongolian', 'Монгол'], ['ne', 'Nepali', 'नेपाली'], ['no', 'Norwegian', 'Norsk'], ['ps', 'Pashto', 'پښتو', 'rtl'],
  ['fa', 'Persian', 'فارسی', 'rtl'], ['pl', 'Polish', 'Polski'], ['pt', 'Portuguese', 'Português'], ['pa', 'Punjabi', 'ਪੰਜਾਬੀ'], ['ro', 'Romanian', 'Română'],
  ['ru', 'Russian', 'Русский'], ['sr', 'Serbian', 'Српски'], ['sk', 'Slovak', 'Slovenčina'], ['sl', 'Slovenian', 'Slovenščina'], ['es', 'Spanish', 'Español'],
  ['sw', 'Swahili', 'Kiswahili'], ['sv', 'Swedish', 'Svenska'], ['tl', 'Tagalog', 'Tagalog'], ['tg', 'Tajik', 'Тоҷикӣ'], ['ta', 'Tamil', 'தமிழ்'],
  ['te', 'Telugu', 'తెలుగు'], ['th', 'Thai', 'ไทย'], ['ti', 'Tigrinya', 'ትግርኛ'], ['tr', 'Turkish', 'Türkçe'], ['uk', 'Ukrainian', 'Українська'],
  ['ur', 'Urdu', 'اردو', 'rtl'], ['uz', 'Uzbek', 'Oʻzbekcha'], ['vi', 'Vietnamese', 'Tiếng Việt'], ['yi', 'Yiddish', 'ייִדיש', 'rtl'],
];

const BY_CODE = new Map(NATIVE_LANGS.map((l) => [l[0], l]));

/** "Hebrew - עברית" (just "English" when both are the same) */
export function nativeLangLabel(code: string): string {
  const l = BY_CODE.get(code);
  if (!l) return code;
  return l[1] === l[2] ? l[1] : `${l[1]} - ${l[2]}`;
}

export const nativeLangDir = (code: string): 'rtl' | 'ltr' => BY_CODE.get(code)?.[3] ?? 'ltr';
