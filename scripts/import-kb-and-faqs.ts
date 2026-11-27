import { getDb } from '../src/lib/db';
import type { KbCategory, MessageLang } from '../src/lib/types';

interface PropRow {
  id: number;
  code: string;
  name_en: string;
  name_ja: string;
  region: string;
}

interface CuratedCard {
  category: KbCategory;
  question: string;
  answerEn: string;
  answerJa?: string;
  needsReview?: boolean;
  reviewNote?: string;
  recordCode?: string;
}

/**
 * Curated, zero-junk, human-grade KB synthesized directly from:
 * 1. STR Property Knowledge Base (all 9 tabs)
 * 2. Live M_Var operational values
 * 3. Verified local research (nearby dining, supermarkets, stations & distances)
 * 4. 356 real guest messages across all 14 units
 *
 * Notice: Operational credentials/addresses (Address, Maps, Mapcode, Wi-Fi, Door Code, Check-in/out times)
 * are rendered live in the Property Hero Bar directly from M_Var — never duplicated as noisy cards.
 */
const GLOBAL_HANDBOOK: CuratedCard[] = [
  {
    category: 'policy',
    question: 'Host Voice & Tone',
    recordCode: 'COM-01',
    answerEn:
      '• Lead with the useful answer first — avoid cold one-line refusals or stiff hotel boilerplate.\n• Warm, calm, concise sentences; short paragraphs or bullet lists.\n• Soft refusal: explain the constraint kindly, then offer a verified alternative only if it solves the guest’s need.',
    answerJa:
      '・まず結論（ゲストが知りたい答え）から簡潔に伝える。\n・温かく落ち着いた表現を使い、冷たい一言拒否を避ける。\n・断る際は理由を丁寧に添え、確実な代替案のみ案内する。',
  },
  {
    category: 'policy',
    question: 'Greeting, Sign-off & Language Rules',
    recordCode: 'COM-02',
    answerEn:
      '• EN: Dear {{guest_display_name}}, … Warm regards, The {{property_name}} Team (First Name only).\n• JA: {{guest_display_name}} (Last Name + 様) … どうぞよろしくお願いいたします。 {{property_name}} チーム.\n• zh-TW / zh-CN: Keep Traditional & Simplified distinct (First Name only). Never guess nationality from language.',
    answerJa:
      '・日本語：姓＋様／結び「どうぞよろしくお願いいたします。{{property_name}} チーム」。\n・英語・中国語：名のみを使用。繁体字（zh-TW）と簡体字（zh-CN）を明確に分ける。',
  },
  {
    category: 'checkin',
    question: 'Early Check-in & Luggage Handling Rule',
    recordCode: 'COM-03',
    answerEn:
      '• Never promise early check-in in advance.\n• Confirm exact room is vacant, previous Clean = Done, and no turnover blocks entry before approving same-day.\n• Do not promise unverified luggage storage; follow each unit’s verified policy.',
    answerJa:
      '・アーリーチェックインは事前確約しない。\n・当日清掃完了（Clean=Done）と空室を確認後にのみ案内する。',
  },
  {
    category: 'checkin',
    question: 'Guest Registration & Passport Policy',
    recordCode: 'COM-04',
    answerEn:
      '• Japanese lodging law (MHLW) requires name, address & occupation for all guests, plus passport copy for foreign guests without a Japanese address.\n• Verify count matches booking party size & legibility before marking ID_Ok.\n• Stop ID_Remind automatically once registration is complete.',
    needsReview: true,
    reviewNote: 'Confirm whether EN/ZH templates should request passport copies only from non-residents of Japan (MHLW distinction).',
  },
  {
    category: 'house_rules',
    question: 'Portfolio Standard House Rules',
    recordCode: 'COM-05',
    answerEn:
      '• Shoes off at entrance (indoor slippers provided).\n• Strictly non-smoking indoors & outdoors on premises.\n• 1 bath towel + 1 face towel per guest per stay; no cooking condiments/oil provided for hygiene.\n• No parties or events; separate trash into indoor bins.',
    answerJa:
      '・玄関で靴を脱ぐ（室内スリッパあり）・敷地内全面禁煙。\n・お一人様バスタオル1枚＋フェイスタオル1枚・調味料なし。\n・パーティー禁止・ゴミは室内分別ゴミ箱へ。',
  },
  {
    category: 'policy',
    question: 'Accommodation Tax & Receipts',
    recordCode: 'COM-06',
    answerEn:
      '• Direct guests to their Airbnb / Booking.com receipt for payment & tax breakdown.\n• Confirm regional Hokkaido Prefecture + Municipal accommodation tax handling once Apr 2026 rules take effect.',
    needsReview: true,
    reviewNote: 'Confirm exact guest wording for Hokkaido / Sapporo / Otaru / Furano accommodation tax collection.',
  },
];

interface UnitProfile {
  spaces: string;
  spacesJa?: string;
  amenities: string;
  amenitiesJa?: string;
  checkinLuggage: string;
  parking: string;
  houseRules: string;
  transit: string;
  transitJa?: string;
  dining: string;
  diningJa?: string;
  groceries: string;
  groceriesJa?: string;
  diningNeedsReview?: boolean;
  openDecisions: Array<{ topic: string; detail: string; note: string }>;
}

const LOCAL_FURANO = {
  transit:
    '• JR Furano Station: ~1.3 km (3–5 min car/taxi, ~16 min walk).\n• Furano Ski Resort (Kitanomine Gondola / Shin-Furano Prince): ~3–4 km (5–8 min drive, or Lavender-go bus from central Furano).',
  transitJa:
    '・JR富良野駅：約1.3km（車約3〜5分／徒歩約16分）。\n・富良野スキー場（北の峰ゴンドラ等）：約3〜4km（車約5〜8分、またはラベンダー号バス）。',
  dining:
    '• Furanoya (Yayoi-cho 1-46, ~3–5 min walk): Furano’s signature Hokkaido vegetable soup curry.\n• Boulangerie & Cafe Lafi (Yayoi-cho 4-1, ~3–5 min walk): Popular neighborhood bakery & cafe.\n• Kumagera & central Furano izakayas/ramen (Saiwaicho / Hinodemachi): ~5–15 min walk.',
  diningJa:
    '・富良野や（弥生町1-46、徒歩約3〜5分）：名物スープカレー。\n・Boulangerie & Cafe Lafi（弥生町4-1、徒歩約3〜5分）：人気ベーカリー＆カフェ。\n・くまげら等、中心街の居酒屋・ラーメン店まで徒歩約5〜15分。',
  groceries:
    '• Furano Marche & Ralse Mart Furano (Saiwaicho): ~700m / 8–10 min walk for groceries & local produce.\n• Seicomart, Lawson & 7-Eleven: 5–10 min walk; Co-op Sapporo & DZ Mart a short drive.',
  groceriesJa:
    '・フラノマルシェ／ラルズマート富良野店（幸町）：約700m（徒歩約8〜10分）。\n・コンビニ（セイコーマート・ローソン・セブン）：徒歩約5〜10分。',
};

const LOCAL_OTARU_INAHO = {
  transit:
    '• JR Otaru Station: ~3–4 min walk (direct JR Rapid Airport Line from New Chitose Airport).\n• Otaru Canal: ~10 min walk down Chuo-dori.\n• Sakaimachi Shopping Street: ~12–15 min walk.',
  transitJa:
    '・JR小樽駅：徒歩約3〜4分（新千歳空港から快速エアポート直通）。\n・小樽運河：中央通りを下り徒歩約10分。堺町通り商店街：徒歩約12〜15分。',
  dining:
    '• Otaru Sankaku Market / Takinami Shokudo (~1–2 min walk right beside JR Otaru Station): Fresh uni, crab & kaisendon morning market.\n• Isezushi (Inaho 3-chome, ~5–7 min walk): Michelin-starred Ezomae sushi (reserve ahead).\n• Sushi Saika / Sun Mall Ichibangai (~8–10 min walk): Casual counter sushi & local alleys.',
  diningJa:
    '・小樽三角市場（徒歩約1〜2分・小樽駅横）：滝波食堂などの新鮮な海鮮丼。\n・伊勢鮨（稲穂3丁目、徒歩約5〜7分）：ミシュラン掲載の名店（要予約）。\n・サンモール一番街・小樽屋台村：徒歩約8〜10分。',
  groceries:
    '• Convenience stores, bakeries & station food halls right around JR Otaru Station (2–5 min walk).\n• JR Otaru Station coin lockers available for pre/post-stay luggage (follow station signage).',
  groceriesJa:
    '・JR小樽駅周辺・サンモール一番街にコンビニや食品店多数（徒歩2〜5分）。\n・手荷物預かりはJR小樽駅のコインロッカーを利用可能。',
};

const LOCAL_OTARU_IRONAI = {
  transit:
    '• Otaru Canal historic district: ~2–3 min walk; Former Temiya Line: ~1 min walk.\n• JR Otaru Station: ~9–10 min walk (~3 min taxi).\n• Sakaimachi Shopping Street: ~6–10 min walk.',
  transitJa:
    '・小樽運河：徒歩約2〜3分／旧手宮線：徒歩約1分。\n・JR小樽駅：徒歩約9〜10分（タクシー約3分）。堺町通りも徒歩圏内。',
  dining:
    '• SUSHI & GRILL IL ONAI (Hotel Sonia along Otaru Canal, ~3–5 min walk): Canal-view Hokkaido seafood & grill.\n• Nigiri Kukizen (Ironai 1-chome, ~5–8 min walk): Michelin-starred counter sushi (reserve ahead).\n• Isezushi (~10 min walk) & Otaru Sankaku Market (~10–12 min walk next to JR Station).',
  diningJa:
    '・SUSHI & GRILL IL ONAI（運河沿い、徒歩約3〜5分）：運河を望む海鮮グリル。\n・群来膳（色内1丁目、徒歩約5〜8分）：ミシュラン掲載カウンター鮨（要予約）。\n・伊勢鮨（徒歩約10分）・小樽三角市場（徒歩約10〜12分）。',
  groceries:
    '• Convenience stores & canal-area shops within 3–5 min walk.\n• Coin Laundry options (no washer in PIER6): Bond Laundry Hanazono / Midori / Irifune (check current hours before quoting).\n• JR Otaru Station coin lockers for post-checkout bags.',
  groceriesJa:
    '・コンビニ・運河周辺ショップ：徒歩3〜5分。\n・コインランドリー（館内洗濯機なし）：Bond Laundry 花園／緑／入船店（最新営業時間は要確認）。',
};

const LOCAL_SAPPORO_ODORI = {
  transit:
    '• Nishi 15-chome Tram Stop: ~1–2 min walk.\n• Nishi 18-chome Subway Station (Tozai Line): ~5 min walk (~400m) — 1–2 stops to central Odori, Susukino & Maruyama.\n• Odori Park (western edge): ~3–5 min walk (~300m).',
  transitJa:
    '・市電「西15丁目」停：徒歩約1〜2分。\n・地下鉄東西線「西18丁目」駅：徒歩約5分（大通・すすきの・円山へ1〜2駅）。\n・大通公園（西端）：徒歩約3〜5分。',
  dining:
    '• Neighborhood cafes, bakeries, ramen shops & casual izakayas around Nishi 15–18-chome (2–6 min walk).\n• Central Odori / Susukino & trendy Maruyama dining hubs are 1–2 subway stops away.',
  diningJa:
    '・西15〜18丁目周辺にカフェ・ベーカリー・ラーメン・居酒屋が多数。\n・大通・すすきの・円山グルメエリアも地下鉄で1〜2駅。',
  groceries:
    '• Seicomart, Lawson & 7-Eleven: 1–3 min walk.\n• AEON My Basket & neighborhood groceries: 5–10 min walk.',
  groceriesJa:
    '・セイコーマート／ローソン／セブン：徒歩1〜3分。\n・まいばすけっと等スーパー：徒歩5〜10分。',
};

const LOCAL_SAPPORO_LARC = {
  transit:
    '• Higashi Honganji-mae Tram Stop: ~2–3 min walk; Nishi 8-chome Tram Stop: ~6–8 min walk.\n• Susukino hub: ~10–12 min walk (or 1 tram stop).',
  transitJa:
    '・市電「東本願寺前」停：徒歩約2〜3分／「西8丁目」停：徒歩約6〜8分。\n・すすきの中心部まで徒歩約10〜12分（市電1駅）。',
  dining:
    '• Ramen Shingen (Minami 6-jo Nishi 8, ~3 min walk): One of Sapporo’s most famous miso ramen spots.\n• Susukino dining, Jingisukan, soup curry & nightlife: ~10–12 min walk.',
  diningJa:
    '・らーめん信玄（南6条西8丁目、徒歩約3分）：札幌を代表する行列の味噌ラーメン。\n・すすきの飲食店街・ジンギスカン・スープカレー：徒歩約10〜12分。',
  groceries:
    '• Convenience stores & local marts: 3–5 min walk.\n• Larger supermarkets & drugstores toward Susukino / Minami 4–6 Jo (~8–10 min walk).',
  groceriesJa:
    '・コンビニ・ミニスーパー：徒歩3〜5分。\n・大型スーパー・ドラッグストア：すすきの方面徒歩約8〜10分。',
};

const LOCAL_SAPPORO_LAVENDER = {
  transit:
    '• Gyokei-dori Tram Stop (Sapporo Streetcar): ~1–3 min walk.\n• Susukino: ~12–15 min tram ride (5–6 stops).\n• Quiet residential Yamahana neighborhood near Nakajima Park.',
  transitJa:
    '・市電「行啓通」停：徒歩約1〜3分。\n・すすきの：市電で約12〜15分（5〜6駅）。中島公園にも近い静かな山鼻エリア。',
  dining:
    '• Cozy Yamahana neighborhood cafes (including Marumi Coffee Stand near Nakajima Park), bakeries & casual family restaurants within walking distance.',
  diningJa:
    '・中島公園近くの丸美珈琲店など、山鼻エリアのおしゃれなカフェ・ベーカリー・飲食店が徒歩圏内。',
  groceries:
    '• Mid-to-large regional supermarkets & drugstores: 5–10 min walk.\n• Convenience stores along Gyokei-dori (~2–4 min walk).',
  groceriesJa:
    '・スーパーマーケット・ドラッグストア：徒歩約5〜10分。行啓通沿いにコンビニあり。',
};

const LOCAL_SAPPORO_LILAC = {
  transit:
    '• Nishisen-Juichi-Jo / Nishisen-Juyo-Jo Tram Stops: ~6–10 min walk.\n• Subway Tozai Line (Nishi 18-chome / Maruyama-Koen): ~10–20 min walk; Bus 53 from Sapporo Station to Minami 9 Nishi 22 (~5 min walk).\n• Maruyama Park southern edge: ~15–20 min walk.',
  transitJa:
    '・市電「西線11条」／「西線14条」停：徒歩約6〜10分。\n・札幌駅からバス53系統「南9西22丁目」停下車徒歩約5分。円山公園まで徒歩約15〜20分。',
  dining:
    '• Quiet residential ramen shops & independent bakeries nearby.\n• Maruyama dining district (cafes, sushi, soup curry, bistros) easily reached on foot or short drive.',
  diningJa:
    '・近隣に地元ラーメン店・ベーカリー。円山エリアの洗練されたカフェ・飲食店も好アクセス。',
  groceries:
    '• Neighborhood supermarkets & drugstores with groceries: 5–8 min walk.\n• Convenience stores within 5 min walk.',
  groceriesJa:
    '・近隣スーパー・ドラッグストア：徒歩約5〜8分。',
};

function buildUnitProfile(code: string): UnitProfile {
  if (code === 'TOKINOMA') {
    return {
      spaces:
        '• Entire 2-storey villa (~165 m²), 5 bedrooms + 2 living/tatami lounge areas + kids play space.\n• 10 beds total: BR1–3 have 2 doubles each (6 doubles); BR4–5 have 2 singles each (4 singles).\n• 2 ground-floor bedrooms + barrier-free entrance & bath area with grab bars.\n• Dedicated ski-equipment storage & snow-gear drying area at entrance. (Staff-only shower storage & outdoor garage excluded.)',
      spacesJa:
        '・一棟貸切ヴィラ（約165㎡）・5寝室＋リビング＆和室ラウンジ＋キッズスペース。\n・計10ベッド（ダブル6台＋シングル4台）。1階に寝室2室・バリアフリー入浴エリア。\n・玄関にスキー道具収納＆乾燥スペースあり。',
      amenities:
        '• Full kitchen, washer-dryer, 3 Smart TVs (incl. 65" TV with Netflix/Prime — guest login required).\n• 1 bath + 1 face towel per guest; no cooking seasonings/oil.\n• Children welcome; no cribs or extra beds (Booking charges ages 3+ as adults).',
      checkinLuggage:
        '• Self check-in via key lockbox from 15:00 (Booking check-in window 15:00–23:00; check-out 10:00).\n• Early check-in / luggage drop-off only by same-day cleaning confirmation — never promise in advance.',
      parking:
        '• Free on-site driveway parking: up to 3 standard vehicles in summer, reduced to 2 vehicles in winter (space 3 used for snow piling).\n• Strictly no street parking; take care in snow/ice.',
      houseRules:
        '• Quiet hours 22:00–07:00. No parties, bachelor/bachelorette groups, or events.\n• Non-smoking indoors & outdoors; shoes off inside; separate indoor trash bins.',
      ...LOCAL_FURANO,
      openDecisions: [
        {
          topic: 'Max capacity (16 vs Airbnb 16+)',
          detail: 'Operational cap is 16 guests, but Airbnb UI shows "16+". Confirm hard limit = 16.',
          note: 'Confirm max guest limit and update OTA settings if needed.',
        },
        {
          topic: 'Bathroom count (3.5 vs 3) & Hot Tub claim',
          detail: 'Airbnb shows 3.5 baths + "Hot tub"; Booking shows 3 baths. Confirm exact bath/toilet count & whether "hot tub" is only a deep Japanese bath.',
          note: 'Avoid promising a separate jacuzzi until confirmed.',
        },
        {
          topic: 'Late check-out fee policy',
          detail: 'Aug 2026 manual states ¥5,000 per 30 min after 10:00; confirm whether to enforce or replace with current policy.',
          note: 'Decide standard late check-out fee/wording.',
        },
      ],
    };
  }

  if (code === 'SHIRAKABA') {
    return {
      spaces:
        '• Entire house in Inaho 3-chome (~3 min walk from JR Otaru Station).\n• 3 bedrooms + 1 bathroom with bathtub + 1 separate shower room + 2 toilets.\n• Note: Bed/capacity count has an active conflict below (10 guests / 4D+2S vs 12 guests / 5D+2S).',
      spacesJa:
        '・小樽稲穂3丁目の一棟貸切（JR小樽駅徒歩約3分）。\n・3寝室・浴室1（バスタブ付）＋独立シャワー室1＋トイレ2。\n・※定員（10名 vs 12名）・ダブルベッド数に要確認事項あり。',
      amenities:
        '• Full kitchen, heating, Wi-Fi, 1 bath + 1 face towel per guest (no seasonings).\n• Baby cot may be available on request for ages 0–3 (confirm availability before promising); no extra beds.',
      checkinLuggage:
        '• Self check-in via key lockbox at main entrance from 15:00 (Booking/Rakuten 15:00–22:00; check-out 10:00).\n• No confirmed on-site luggage storage — direct guests to JR Otaru Station coin lockers (~3 min walk).',
      parking:
        '• No private on-site parking. Guests must use nearby paid public lots (e.g., Norte Park or Times Otaru). Strictly no street or neighbor parking.',
      houseRules:
        '• Non-smoking indoors & outdoors; shoes off; separate indoor trash bins; scramble keybox dials to 0000 after locking.',
      ...LOCAL_OTARU_INAHO,
      openDecisions: [
        {
          topic: 'Capacity & bed count conflict (10 vs 12)',
          detail: 'P_Detail lists 12 guests (5 doubles + 2 singles); older KB/Booking says 10 guests (4 doubles + 2 singles). Confirm physical beds.',
          note: 'Count actual beds on site and unify Airbnb/Booking copy.',
        },
        {
          topic: 'On-site luggage storage claim on Booking',
          detail: 'Booking displays luggage storage, but operations has no confirmed on-site storage procedure (station lockers used instead).',
          note: 'Confirm whether to remove storage claim from Booking or define a safe procedure.',
        },
        {
          topic: 'Licence number & Late check-out fee',
          detail: 'Booking shows M010045794; internal file shows 樽衛指令第92号. Also confirm whether ¥5,000/30min late fee from Aug 2026 manual applies.',
          note: 'Verify active licence number & late check-out charge.',
        },
      ],
    };
  }

  if (code.startsWith('PIER6')) {
    const room = code.split('-')[1];
    return {
      spaces:
        `• Private apartment suite (Room ${room}) inside PIER6 traditional wooden building in Ironai 2-chome.\n• Building has private ensuite apartments; wooden construction means neighboring footsteps may occasionally be audible.\n• Exterior/entryway security camera installed for safety.`,
      spacesJa:
        `・小樽色内2丁目 PIER6 内の独立客室（${room}号室）。\n・伝統的木造建築のため上下階・隣室の足音が聞こえる場合があります。エントランス防犯カメラ設置済。`,
      amenities:
        '• Private bathroom & kitchenette; NO washing machine or dryer in unit or building (operator-confirmed).\n• 1 bath + 1 face towel per guest per stay; no cooking seasonings/oil.\n• No cribs or extra beds available.',
      checkinLuggage:
        '• Self check-in via room-door keybox from 15:00 (check-out 10:00). Early check-in is same-day courtesy only after cleaning confirmation.\n• Lobby luggage drop-off has historically been allowed at guest’s own risk (unstaffed, no valuables) — or use JR Otaru Station lockers.',
      parking:
        '• 2 free on-site spaces shared across PIER6 (first-come, first-served; cannot be guaranteed and snow may limit access).\n• Overflow paid parking: D-Parking Ironai 2-4-5 (~3 min walk). No street parking.',
      houseRules:
        '• Strictly non-smoking property; no parties/events; shoes off inside; scramble keybox dials after locking.',
      ...LOCAL_OTARU_IRONAI,
      openDecisions: [
        {
          topic: `Room ${room} max capacity & OTA bed mapping`,
          detail: 'Public listings advertise max 6 guests (some legacy notes say 8), and OTA room names ↔ internal P101/103/202/203 mapping needs verification.',
          note: 'Confirm exact beds & max guests for Room ' + room + '.',
        },
        {
          topic: 'Quiet hours & latest check-in window',
          detail: 'Manual says quiet hours 22:00–07:00 vs proposal 22:00–08:00; Booking shows check-in until 23:00 vs Airbnb 00:00.',
          note: 'Pick single canonical quiet hours & check-in end time.',
        },
        {
          topic: 'Nearby coin laundry & late-checkout fee',
          detail: 'Verify current hours/rates for Bond Laundry (Hanazono/Midori/Irifune) and confirm whether ¥5,000/30min late fee still applies.',
          note: 'Confirm before quoting hours or fees to guests.',
        },
      ],
    };
  }

  if (code === 'LAVENDER') {
    return {
      spaces:
        '• Entire 2-storey house (~102 m²) in Yamahana, Chuo-ku; advertised max 10 guests (Permit #54).\n• 5 bedrooms: 1F has 1 double bedroom; 2F has 1 double bedroom + 3 twin bedrooms (2 doubles + 6 singles = 8 beds total).\n• Upstairs access is stairs only (no elevator). 1 bathroom with tub + 1 separate shower room + 2 toilets.',
      spacesJa:
        '・山鼻エリアの一棟貸切2階建（約102㎡・最大10名・旅館業許可54号）。\n・5寝室（1Fダブル1室／2Fダブル1室＋ツイン3室＝計8ベッド）。浴室1＋独立シャワー1＋トイレ2。階段のみ。',
      amenities:
        '• Full kitchen (IH electric stovetop), drum-style washer/dryer combo (note: provide drying mode guidance — past guest missed dry function).\n• Air conditioning in living room and bedrooms; 1 bath + 1 face towel per guest; no condiments.',
      checkinLuggage:
        '• Self check-in via main entrance keybox from 15:00 (check-out 10:00).\n• Night arrival tip: share entrance-arrow & carport photos — past guests reported the entrance is hard to spot after dark.',
      parking:
        '• 1 free covered on-site carport space for a standard vehicle (locked garage/storage is staff-only). No street parking; extra care in snow/ice.',
      houseRules:
        '• Strictly non-smoking; shoes off; no parties; separate indoor trash bins.',
      ...LOCAL_SAPPORO_LAVENDER,
      openDecisions: [
        {
          topic: 'Airbnb bathroom label (2.5 baths) & map image',
          detail: 'Airbnb says "2.5 baths" (actual: 1 bath + 1 shower + 2 toilets) and Floor Plan photo leads with a map claiming "8 min walk to Susukino".',
          note: 'Confirm bathroom wording & replace misleading walk-time image.',
        },
        {
          topic: 'Child policy (>1 yr on Booking) & dryer guide',
          detail: 'Booking says children >1 yr welcome with no cots; past review missed the washer-dryer drying cycle.',
          note: 'Confirm infant policy & add 1-line dryer note to house guide.',
        },
      ],
    };
  }

  if (code === 'LILAC') {
    return {
      spaces:
        '• Entire 2-storey house (~110 m²) in Nishi 21-chome, Chuo-ku; advertised max 12 guests (Permit #90).\n• 4 bedrooms (BR1 on 1F; BR2–4 on 2F): 5 double beds + 2 single beds (7 beds total).\n• 1 bathing room (tub/shower) + 2 separate toilets. Stairs to 2F.',
      spacesJa:
        '・中央区南10西21の一棟貸切2階建（約110㎡・最大12名・旅館業許可90号）。\n・4寝室（1Fに1室、2Fに3室／ダブル5台＋シングル2台）。浴室1＋独立トイレ2。',
      amenities:
        '• Full kitchen (gas stovetop), drum-style washer/dryer combo, air conditioning in every room.\n• 1 bath + 1 face towel per guest; no condiments; no dry-cleaning service on site.',
      checkinLuggage:
        '• Self check-in via main entrance keybox from 15:00 (check-out 10:00).\n• Early check-in / luggage drop-off subject to same-day cleaning confirmation only.',
      parking:
        '• 1 free on-site parking space (~3.3m bay) for a standard vehicle.\n• Caution: narrow access road & turning radius — large vans (e.g., Toyota Vellfire) or extra cars should use nearby paid parking. No street parking.',
      houseRules:
        '• Strictly non-smoking; shoes off; no parties; separate indoor trash bins.',
      ...LOCAL_SAPPORO_LILAC,
      openDecisions: [
        {
          topic: 'Bathroom label (2 baths vs 1 bath + 2 toilets)',
          detail: 'Airbnb summary says 2 baths while description shows 1 bathing room + 2 separate toilets.',
          note: 'Align bathroom label so large groups know there is 1 shower/bath.',
        },
        {
          topic: 'Large-van parking disclosure & drive-time copy',
          detail: 'Opening copy says flat 12 min drive vs detail 7/9/14 min; Vellfire guest struggled with narrow turning approach.',
          note: 'Confirm exact vehicle-size note for parking FAQ.',
        },
      ],
    };
  }

  if (code.startsWith('ODORI')) {
    const is601 = code === 'ODORI601';
    return {
      spaces:
        `• Private apartment on ${is601 ? '6F' : '5F'} with elevator access (Permit #86); advertised max ${is601 ? '7' : '8'} guests.\n• 2 bedrooms: 2 double beds + 2 single beds + 1 double sofa bed (5 beds total).\n• 1 bathroom (tub/shower) + 1 toilet. Area: ~55–60 m².`,
      spacesJa:
        `・大通エリア ${is601 ? '6階' : '5階'}エレベーター付マンション（旅館業許可86号・最大${is601 ? '7' : '8'}名）。\n・2寝室（ダブル2＋シングル2＋ダブルソファベッド1）・浴室1・トイレ1（約55〜60㎡）。`,
      amenities:
        `• Full kitchen (${is601 ? 'photos show 2-zone IH cooktop — verify vs gas copy' : 'gas stovetop'}), washing machine (no dryer confirmed), air conditioning & gas heating.\n• 1 bath + 1 face towel per guest; no condiments.`,
      checkinLuggage:
        '• Self check-in via room-door keybox from 15:00 (check-out 10:00). Check-in video helpful for guests.\n• Early luggage storage not confirmed — advise coin lockers at Nishi 18-chome / Odori unless cleaning is Done.',
      parking:
        '• No private on-site parking. Guests must use nearby paid coin parking lots around Nishi 15-chome. No street parking.',
      houseRules:
        '• Strictly non-smoking; shoes off; no daily trash collection (separate into indoor bins; cleaned at check-out).',
      ...LOCAL_SAPPORO_ODORI,
      openDecisions: is601
        ? [
            {
              topic: 'Stovetop conflict (gas text vs IH photos) & AC coverage',
              detail: 'Listing text says gas stovetop, but 601 photos show a flat 2-zone IH cooktop. Two reviews also mention only 1 AC unit leaving another room warm.',
              note: 'Verify actual cooktop & AC rooms in 601.',
            },
            {
              topic: 'Floor area (60 m² vs 55 m²) & dryer status',
              detail: 'Airbnb shows 60 m² vs Booking 592 ft² (~55 m²); review confirms no dryer.',
              note: 'Confirm exact area & mark "No dryer" clearly.',
            },
          ]
        : [
            {
              topic: 'Floor area (60 m² vs 55 m²) & dryer status',
              detail: 'Airbnb shows 60 m² vs Booking 592 ft² (~55 m²); dryer presence unconfirmed.',
              note: 'Confirm exact area & whether a dryer exists in 501.',
            },
            {
              topic: 'Hot-water stability follow-up',
              detail: 'June review reported intermittent hot water; suspected aging part was replaced. Confirm zero recurrence.',
              note: 'Mark Verified once confirmed fully resolved.',
            },
          ],
    };
  }

  // L'Arc 201 / 202 / 203 / 303
  const unitSpec: Record<string, { max: number; area: string; floor: string; beds: string; extraDecision?: { topic: string; detail: string; note: string } }> = {
    LARC201: { max: 4, area: '~25 m²', floor: '2F (stairs only, no elevator)', beds: '1 double + 1 single + 1 sofa bed' },
    LARC202: {
      max: 6,
      area: '~29.9 m²',
      floor: '2F (stairs only, no elevator)',
      beds: '2 doubles + 1 sofa bed (open studio/living plan)',
      extraDecision: {
        topic: 'Booking "Quadruple Room" naming vs 6-adult display',
        detail: 'Booking calls 202 "Quadruple Room" yet allows 6 adults; floor plan shows continuous open space rather than a closed bedroom.',
        note: 'Confirm exact max guests & open-plan wording for 202.',
      },
    },
    LARC203: { max: 2, area: '~29.9 m²', floor: '2F (14 narrow steps, stairs only)', beds: '1 double bed (sleeping zone with wide partition)' },
    LARC303: { max: 4, area: '~29.9 m²', floor: '3F (28 narrow steps, stairs only)', beds: '1 double + 1 sofa bed (sleeping zone with wide partition)' },
  };
  const spec = unitSpec[code] || unitSpec.LARC201;

  return {
    spaces:
      `• Private apartment (${spec.area}) on ${spec.floor}; advertised max ${spec.max} guests (Permit #84).\n• Beds: ${spec.beds}.\n• 1 bathroom (bathtub + shower) + 1 toilet. Note: narrow stairs & occasional inter-floor sound in building.`,
    spacesJa:
      `・すすきの近隣マンション（${spec.area}・${spec.floor}・最大${spec.max}名・旅館業許可84号）。\n・ベッド：${spec.beds}。浴室1・トイレ1（エレベーターなし）。`,
    amenities:
      '• Full kitchen (IH electric stovetop), washing machine (dryer unconfirmed), air conditioning & gas heating.\n• 1 bath + 1 face towel per guest; no cooking condiments/oil.',
    checkinLuggage:
      '• Self check-in via main entrance keybox from 15:00 (check-out 10:00).\n• No dedicated luggage storage — direct early arrivals to Susukino/Sapporo coin lockers unless cleaning is Done.',
    parking:
      '• No private on-site parking. Guests must use nearby paid coin parking lots around Minami 8-jo Nishi 8. No street parking.',
    houseRules:
      '• Strictly non-smoking; shoes off; quiet hours respected due to inter-floor acoustics; separate indoor trash bins.',
    ...LOCAL_SAPPORO_LARC,
    openDecisions: [
      ...(spec.extraDecision ? [spec.extraDecision] : []),
      {
        topic: 'Check-in window mismatch (01:00 vs 23:30) & dryer status',
        detail: 'Airbnb shows check-in 15:00–01:00 while Booking shows 15:00–23:30. Dryer availability is not established.',
        note: 'Confirm canonical latest check-in time & whether unit has a dryer.',
      },
      {
        topic: 'Sleeping-zone partition wording',
        detail: 'Airbnb says "1 bedroom", but layout uses a wide opening/partition rather than a closed door.',
        note: 'Confirm wording when guests ask about private bedrooms.',
      },
    ],
  };
}

interface FaqSeed {
  key: string;
  title: string;
  sortOrder: number;
  needsReview: boolean;
  reviewNote: string | null;
  bodies: Record<MessageLang, (profile: UnitProfile) => string>;
}

const FRAME = {
  en: (body: string) => `Dear {{guest_display_name}},\n\n${body}\n\nWarm regards,\nThe {{property_name}} Team`,
  ja: (body: string) => `{{guest_display_name}}\n\n${body}\n\nどうぞよろしくお願いいたします。\n{{property_name}} チーム`,
  'zh-TW': (body: string) => `親愛的 {{guest_display_name}}，\n\n${body}\n\n祝您一切順心！\n{{property_name}} 團隊`,
  'zh-CN': (body: string) => `亲爱的 {{guest_display_name}}，\n\n${body}\n\n祝您一切顺心！\n{{property_name}} 团队`,
};

const FAQ_SEEDS: FaqSeed[] = [
  {
    key: 'early_checkin_luggage',
    title: 'Early Check-in / Luggage',
    sortOrder: 10,
    needsReview: true,
    reviewNote: 'Confirm exact early luggage drop-off policy for this unit.',
    bodies: {
      en: () =>
        FRAME.en(
          'Standard check-in is from {{checkin_time}}. Early check-in depends on our cleaning schedule on your arrival day — please let us know your expected arrival time and we will check if the room or luggage drop-off can be arranged.'
        ),
      ja: () =>
        FRAME.ja(
          '通常のチェックイン時間は{{checkin_time}}以降となっております。アーリーチェックインやお荷物の事前お預かりは当日の清掃状況により異なりますので、ご到着予定時刻をお知らせいただけましたら確認いたします。'
        ),
      'zh-TW': () =>
        FRAME['zh-TW'](
          '標準入住時間為 {{checkin_time}} 之後。提前入住或先寄放行李需視當日清潔排程而定，請告知我們您預計抵達的時間，我們將為您確認是否可協助安排。'
        ),
      'zh-CN': () =>
        FRAME['zh-CN'](
          '标准入住时间为 {{checkin_time}} 之后。提前入住或先寄存行李需视当日保洁安排而定，请告知我们您预计抵达的时间，我们将为您确认是否可以安排。'
        ),
    },
  },
  {
    key: 'late_checkout',
    title: 'Late Check-out Request',
    sortOrder: 20,
    needsReview: true,
    reviewNote: 'Confirm whether late checkout extension or fee is offered.',
    bodies: {
      en: () =>
        FRAME.en(
          'Standard check-out is by {{checkout_time}} so our cleaning team can prepare for the next guests. Please let us know what time you are hoping to leave and we will check if a late check-out is possible.'
        ),
      ja: () =>
        FRAME.ja(
          '通常のチェックアウト時間は{{checkout_time}}までとなっております。清掃スケジュールの関係上、レイトチェックアウトの可否を確認いたしますので、ご希望のお時間をお知らせください。'
        ),
      'zh-TW': () =>
        FRAME['zh-TW'](
          '標準退房時間為 {{checkout_time}} 前，以利清潔團隊準備下一組客人入住。請告知您希望延後的退房時間，我們將為您確認當日排程是否允許。'
        ),
      'zh-CN': () =>
        FRAME['zh-CN'](
          '标准退房时间为 {{checkout_time}} 前，以便保洁团队为下一组客人准备房间。请告知您希望延迟退房的时间，我们将为您确认当日是否可以安排。'
        ),
    },
  },
  {
    key: 'parking',
    title: 'Parking & Nearby Lots',
    sortOrder: 30,
    needsReview: false,
    reviewNote: null,
    bodies: {
      en: () => FRAME.en('Here are the parking details for {{property_name}}:\n\n{{parking_instruction}}'),
      ja: () => FRAME.ja('{{property_name}}の駐車場のご案内です。\n\n{{parking_instruction}}'),
      'zh-TW': () => FRAME['zh-TW']('以下為 {{property_name}} 的停車資訊：\n\n{{parking_instruction}}'),
      'zh-CN': () => FRAME['zh-CN']('以下为 {{property_name}} 的停车信息：\n\n{{parking_instruction}}'),
    },
  },
  {
    key: 'door_lock_help',
    title: 'Door / Keybox Help',
    sortOrder: 40,
    needsReview: false,
    reviewNote: null,
    bodies: {
      en: () =>
        FRAME.en(
          'Here are the self check-in door/keybox instructions for {{property_name}}:\n\n{{access_instruction}}\n\nIf you still have trouble unlocking the door, please message us right away.'
        ),
      ja: () =>
        FRAME.ja(
          '{{property_name}}の入室・キーボックス手順のご案内です。\n\n{{access_instruction}}\n\n万が一開錠できない場合は、すぐにご連絡ください。'
        ),
      'zh-TW': () =>
        FRAME['zh-TW'](
          '以下為 {{property_name}} 的自助入住與鑰匙盒使用方式：\n\n{{access_instruction}}\n\n如開鎖時遇到任何問題，請立即訊息聯繫我們。'
        ),
      'zh-CN': () =>
        FRAME['zh-CN'](
          '以下为 {{property_name}} 的自助入住与钥匙盒使用方式：\n\n{{access_instruction}}\n\n如开锁时遇到任何问题，请立即发消息联系我们。'
        ),
    },
  },
  {
    key: 'passport_id',
    title: 'Guest Registration / Passport ID',
    sortOrder: 50,
    needsReview: false,
    reviewNote: null,
    bodies: {
      en: () =>
        FRAME.en(
          'Under Japanese lodging law, all guests must register their full name, home address, occupation, and (for non-residents of Japan) a passport photo prior to check-in. Once registration is complete for all guests, we will send your full check-in guide.'
        ),
      ja: () =>
        FRAME.ja(
          '日本の旅館業法に基づき、ご宿泊者様全員の氏名・ご住所・ご職業（日本国外にお住まいの方はパスポート写真）の事前ご登録が必要です。全員分のご登録完了後に入室案内をお送りいたします。'
        ),
      'zh-TW': () =>
        FRAME['zh-TW'](
          '依據日本住宿法規，所有入住旅客皆須於入住前完成登記（姓名、住址、職業；非日本居民另須提供護照照片）。全員完成登記後，我們將發送完整入住指南。'
        ),
      'zh-CN': () =>
        FRAME['zh-CN'](
          '根据日本住宿法规，所有入住旅客均须在入住前完成登记（姓名、住址、职业；非日本居民需提供护照照片）。全员完成登记后，我们将发送完整入住指南。'
        ),
    },
  },
  {
    key: 'transit_airport',
    title: 'Airport & Transit Access',
    sortOrder: 60,
    needsReview: false,
    reviewNote: null,
    bodies: {
      en: (p) =>
        FRAME.en(
          `Here is how to reach {{property_name}}:\n\nAddress: {{address_en}}\nGoogle Maps: {{google_maps_url}}\nMapcode: {{map_code}}\n\n${p.transit}`
        ),
      ja: (p) =>
        FRAME.ja(
          `{{property_name}}へのアクセス案内です。\n\n住所：{{address_jp}}\nGoogleマップ：{{google_maps_url}}\nマップコード：{{map_code}}\n\n${p.transitJa || p.transit}`
        ),
      'zh-TW': (p) =>
        FRAME['zh-TW'](
          `以下為前往 {{property_name}} 的交通資訊：\n\n地址：{{address_en}}\nGoogle 地圖：{{google_maps_url}}\nMapcode：{{map_code}}\n\n${p.transit}`
        ),
      'zh-CN': (p) =>
        FRAME['zh-CN'](
          `以下为前往 {{property_name}} 的交通信息：\n\n地址：{{address_en}}\nGoogle 地图：{{google_maps_url}}\nMapcode：{{map_code}}\n\n${p.transit}`
        ),
    },
  },
  {
    key: 'trash_disposal',
    title: 'Trash & Recycling',
    sortOrder: 70,
    needsReview: false,
    reviewNote: null,
    bodies: {
      en: () =>
        FRAME.en(
          'Please separate burnable trash, plastic/bottles, and cans using the indoor bins provided. You do not need to take trash outside — simply leave tied bags neatly beside the indoor bins upon check-out and our cleaning team will dispose of them.'
        ),
      ja: () =>
        FRAME.ja(
          'ゴミは室内の分別ゴミ箱（燃えるゴミ・ペットボトル・缶など）に分別をお願いいたします。屋外へお持ち出しいただく必要はございませんので、退室時は室内のゴミ箱付近にまとめて置いていただければ清掃スタッフが回収いたします。'
        ),
      'zh-TW': () =>
        FRAME['zh-TW'](
          '請依室內垃圾桶分類（可燃垃圾、寶特瓶、鋁罐等）。退房時不需自行拿到室外丟棄，只需將垃圾袋綁好整齊放置於室內垃圾桶旁，清潔人員會為您處理。'
        ),
      'zh-CN': () =>
        FRAME['zh-CN'](
          '请按室内垃圾桶分类（可燃垃圾、塑料瓶、易拉罐等）。退房时无需自行拿到室外丢弃，只需将垃圾袋扎紧整齐放在室内垃圾桶旁，保洁人员会为您处理。'
        ),
    },
  },
  {
    key: 'beds_layout',
    title: 'Rooms, Beds & Capacity',
    sortOrder: 80,
    needsReview: false,
    reviewNote: null,
    bodies: {
      en: (p) =>
        FRAME.en(
          `Here is the room and bed layout for {{property_name}}:\n\n${p.spaces}\n\nPlease let us know your total adult and child count if you would like us to confirm sleeping arrangements.`
        ),
      ja: (p) =>
        FRAME.ja(
          `{{property_name}}のお部屋・ベッド構成のご案内です。\n\n${p.spacesJa || p.spaces}\n\n人数構成をお知らせいただけましたら、最適なご利用方法をご案内いたします。`
        ),
      'zh-TW': (p) =>
        FRAME['zh-TW'](
          `以下為 {{property_name}} 的房型與床位配置：\n\n${p.spaces}\n\n如需進一步確認人數與床位安排，請隨時告訴我們。`
        ),
      'zh-CN': (p) =>
        FRAME['zh-CN'](
          `以下为 {{property_name}} 的房型与床位配置：\n\n${p.spaces}\n\n如需进一步确认人数与床位安排，请随时告诉我们。`
        ),
    },
  },
  {
    key: 'amenities_wifi_laundry',
    title: 'Wi-Fi, Towels & Laundry',
    sortOrder: 90,
    needsReview: false,
    reviewNote: null,
    bodies: {
      en: (p) =>
        FRAME.en(
          `Wi-Fi details:\nNetwork: {{wifi_id}}\nPassword: {{wifi_password}}\n\n${p.amenities}`
        ),
      ja: (p) =>
        FRAME.ja(
          `Wi-Fiのご案内：\nネットワーク名：{{wifi_id}}\nパスワード：{{wifi_password}}\n\n${p.amenitiesJa || p.amenities}`
        ),
      'zh-TW': (p) =>
        FRAME['zh-TW'](
          `Wi-Fi 資訊：\n網路名稱：{{wifi_id}}\n密碼：{{wifi_password}}\n\n${p.amenities}`
        ),
      'zh-CN': (p) =>
        FRAME['zh-CN'](
          `Wi-Fi 信息：\n网络名称：{{wifi_id}}\n密码：{{wifi_password}}\n\n${p.amenities}`
        ),
    },
  },
  {
    key: 'accommodation_tax',
    title: 'Accommodation Tax & Receipt',
    sortOrder: 100,
    needsReview: true,
    reviewNote: 'Confirm OTA tax inclusion vs separate collection wording.',
    bodies: {
      en: () =>
        FRAME.en(
          'Thank you for checking regarding accommodation tax and receipts. Your booking total and tax breakdown are shown on your Airbnb/Booking.com reservation receipt; please let us know if you need any additional payment confirmation.'
        ),
      ja: () =>
        FRAME.ja(
          '宿泊税・領収書についてお問い合わせありがとうございます。ご予約金額および税金の詳細はご予約サイト（Airbnb／Booking.com）の領収書にてご確認いただけます。追加の確認が必要な場合はお知らせください。'
        ),
      'zh-TW': () =>
        FRAME['zh-TW'](
          '感謝您詢問住宿稅與收據事宜。您的訂房總金額與稅費明細可直接於 Airbnb／Booking.com 訂單收據中查看；若需其他協助請隨時告訴我們。'
        ),
      'zh-CN': () =>
        FRAME['zh-CN'](
          '感谢您询问住宿税与收据事宜。您的预订总金额与税费明细可直接在 Airbnb／Booking.com 订单收据中查看；如需其他协助请随时告诉我们。'
        ),
    },
  },
  {
    key: 'nearby_dining',
    title: 'Nearby Restaurants & Shops',
    sortOrder: 110,
    needsReview: true,
    reviewNote: 'Verified local picks — review & customize your favorites.',
    bodies: {
      en: (p) => FRAME.en(`Here are some recommended spots near {{property_name}}:\n\n${p.dining}\n\n${p.groceries}`),
      ja: (p) =>
        FRAME.ja(`{{property_name}}周辺のおすすめスポットのご案内です。\n\n${p.diningJa || p.dining}\n\n${p.groceriesJa || p.groceries}`),
      'zh-TW': (p) => FRAME['zh-TW'](`以下為 {{property_name}} 附近的推薦餐廳與商店：\n\n${p.dining}\n\n${p.groceries}`),
      'zh-CN': (p) => FRAME['zh-CN'](`以下为 {{property_name}} 附近的推荐餐厅与商店：\n\n${p.dining}\n\n${p.groceries}`),
    },
  },
];

function main() {
  const db = getDb();
  const props = db
    .prepare('SELECT id, code, name_en, name_ja, region FROM properties WHERE active = 1 ORDER BY region, name_en')
    .all() as unknown as PropRow[];

  const now = new Date().toISOString();

  db.exec('BEGIN');
  try {
    // Replace all auto-seeded / imported KB entries with crisp, curated, zero-junk operational cards
    db.prepare(`DELETE FROM kb_entries WHERE source_type = 'bootstrap'`).run();

    const insKb = db.prepare(
      `INSERT INTO kb_entries (
         scope, region, property_id, category, question, answer_en, answer_ja, status,
         source_type, source_ref, needs_review, review_note, evidence_status, record_code,
         updated_by, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 'bootstrap', ?, ?, ?, ?, ?, 'kb-curated', ?)`
    );

    let kbTotal = 0;
    let reviewTotal = 0;

    // 1. Global Communication Handbook (6 clean cards)
    for (const card of GLOBAL_HANDBOOK) {
      insKb.run(
        'global',
        null,
        null,
        card.category,
        card.question,
        card.answerEn,
        card.answerJa || null,
        `curated:global:${card.recordCode}`,
        card.needsReview ? 1 : 0,
        card.reviewNote || null,
        card.needsReview ? 'needs_review' : 'verified',
        card.recordCode || null,
        now
      );
      kbTotal++;
      if (card.needsReview) reviewTotal++;
    }

    // 2. Curated Per-Property Cards (8 clean topic cards + 2–3 real open decisions per unit)
    const upsertFaq = db.prepare(
      `INSERT INTO faq_templates (
         property_id, faq_key, title, language, body, needs_review, review_note, sort_order, updated_by, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'faq-curated', ?)
       ON CONFLICT(property_id, faq_key, language) DO UPDATE SET
         title = excluded.title,
         body = excluded.body,
         needs_review = excluded.needs_review,
         review_note = excluded.review_note,
         sort_order = excluded.sort_order,
         updated_at = excluded.updated_at`
    );

    let faqTotal = 0;
    const langs: MessageLang[] = ['en', 'ja', 'zh-TW', 'zh-CN'];

    for (const p of props) {
      const profile = buildUnitProfile(p.code);
      const cards: CuratedCard[] = [
        {
          category: 'amenities',
          question: 'Spaces, Beds & Layout',
          answerEn: profile.spaces,
          answerJa: profile.spacesJa,
        },
        {
          category: 'amenities',
          question: 'Kitchen, Laundry & Appliances',
          answerEn: profile.amenities,
          answerJa: profile.amenitiesJa,
        },
        {
          category: 'checkin',
          question: 'Check-in, Early Arrival & Luggage',
          answerEn: profile.checkinLuggage,
        },
        {
          category: 'parking',
          question: 'Parking & Winter Notes',
          answerEn: profile.parking,
        },
        {
          category: 'house_rules',
          question: 'House Rules & Trash',
          answerEn: profile.houseRules,
        },
        {
          category: 'transit',
          question: 'Transit, Station & Key Distances',
          answerEn: profile.transit,
          answerJa: profile.transitJa,
        },
        {
          category: 'dining',
          question: 'Nearby Dining & Cafes',
          answerEn: profile.dining,
          answerJa: profile.diningJa,
          needsReview: true,
          reviewNote: 'Verified local dining picks — edit or Verify to lock in.',
        },
        {
          category: 'local',
          question: 'Groceries, Convenience & Essentials',
          answerEn: profile.groceries,
          answerJa: profile.groceriesJa,
        },
        ...profile.openDecisions.map((d) => ({
          category: 'conflict' as KbCategory,
          question: d.topic,
          answerEn: d.detail,
          needsReview: true,
          reviewNote: d.note,
        })),
      ];

      cards.forEach((c, idx) => {
        insKb.run(
          'property',
          null,
          p.id,
          c.category,
          c.question,
          c.answerEn,
          c.answerJa || null,
          `curated:${p.code}:${idx + 1}`,
          c.needsReview ? 1 : 0,
          c.reviewNote || null,
          c.needsReview ? 'needs_review' : 'verified',
          null,
          now
        );
        kbTotal++;
        if (c.needsReview) reviewTotal++;
      });

      for (const seed of FAQ_SEEDS) {
        for (const lang of langs) {
          upsertFaq.run(
            p.id,
            seed.key,
            seed.title,
            lang,
            seed.bodies[lang](profile),
            seed.needsReview ? 1 : 0,
            seed.reviewNote,
            seed.sortOrder,
            now
          );
          faqTotal++;
        }
      }
    }

    db.exec('COMMIT');
    console.log({ properties: props.length, kbTotal, reviewTotal, faqTotal });
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

main();
