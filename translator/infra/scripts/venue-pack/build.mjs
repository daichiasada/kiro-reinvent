// Builds the re:Invent 2026 venue/event knowledge pack used by the ask Lambda (see ASK_ARCHITECTURE.md, RAG_SOURCES.md).
//
//   node scripts/venue-pack/build.mjs [--sponsors <sponsors-page.txt>] [--retrieved YYYY-MM-DD]
//
// Inputs : ../web/src/data/events.json (catalog + agenda facts, EVENT_SOURCES.md), the facts below (own-words summaries of
//          the official pages, each with the URL that contains the fact), optional sponsors page text (exhibitor names).
// Outputs: knowledge/venue/docs/<id>.md      one topic per file, front matter: title, url, retrieved, venue, kind
//          lambda/ask/venue-index.json        bundled into the Lambda (search is lexical, see ASK_ARCHITECTURE.md)
//          ../web/src/data/venueSources.json  exact URLs the UI may link for venue sources
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const infra = path.resolve(here, '../..');
const args = process.argv.slice(2);
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const RETRIEVED = opt('--retrieved') ?? new Date().toISOString().slice(0, 10);

const U = {
  kbygy: 'https://aws.amazon.com/events/reinvent/know-before-you-go/',
  agenda: 'https://aws.amazon.com/events/reinvent/agenda/',
  keynotes: 'https://aws.amazon.com/events/reinvent/sessions/keynotes/',
  expo: 'https://aws.amazon.com/events/reinvent/experiences/expo/',
  showcase: 'https://aws.amazon.com/events/reinvent/customer-showcase/',
  app: 'https://aws.amazon.com/events/reinvent/mobile-app/',
  faqs: 'https://aws.amazon.com/events/reinvent/faqs/',
  venues: 'https://registration.awsevents.com/flow/awsevents/reinvent2026/venueshotel/page/venuehotel',
  catalog: 'https://registration.awsevents.com/flow/awsevents/reinvent2026/eventcatalog/page/eventcatalog',
  sponsors: 'https://registration.awsevents.com/flow/awsevents/reinvent2026/sponsorcatalog/page/sponsors',
};

const events = JSON.parse(fs.readFileSync(path.join(infra, '../web/src/data/events.json'), 'utf8')).events;
const catalog = events.filter((e) => e.source === 'catalog');

/** @type {{id:string,title:string,url:string,venue:string,kind:string,body:string}[]} */
const docs = [];
const add = (id, title, url, venue, kind, body) => docs.push({ id, title, url, venue, kind, body: body.trim() });

// ---------- generated from events.json: rooms per venue ----------
const VENUES = [
  { id: 'venetian', ja: 'ザ・ベネチアン (The Venetian)', en: 'The Venetian', key: 'venetian' },
  { id: 'wynn', ja: 'ウィン / アンコール (Wynn / Encore)', en: 'Wynn / Encore', key: 'wynn' },
  { id: 'mgm', ja: 'MGM グランド (MGM Grand)', en: 'MGM Grand', key: 'mgm' },
  { id: 'caesars-forum', ja: 'シーザーズ フォーラム (Caesars Forum)', en: 'Caesars Forum', key: 'caesars-forum' },
  { id: 'caesars-palace', ja: 'シーザーズ パレス (Caesars Palace)', en: 'Caesars Palace', key: 'caesars-palace' },
];
const KIND_NOTE = {
  venetian: 'Expo (展示会場) と基調講演の会場です。バッジ受け取りもあります。',
  wynn: 'Wynn と Encore の 2 つのホテルをまとめて 1 つの会場として扱います。木曜はセキュリティ関連のプログラムが集まります。',
  mgm: 'セッション会場です。バッジ受け取りもあります。',
  'caesars-forum': 'プログラム専用の会場 (宿泊施設ではありません)。Customer Showcase があります。',
  'caesars-palace': 'セッション会場とネットワーキングレセプションの会場です。',
};
for (const v of VENUES) {
  const rooms = new Map();
  for (const e of catalog.filter((x) => x.venueId === v.key)) {
    const parts = e.room.split('/').map((s) => s.trim());
    const name = parts.slice(1, 3).join(' / ') || parts[0];
    rooms.set(name, (rooms.get(name) ?? 0) + 1);
  }
  const top = [...rooms.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([n]) => n);
  add(
    `venue-${v.id}`, `${v.ja} の会場情報`, U.venues, v.id, 'venue',
    `${v.ja}: re:Invent 2026 の会場の 1 つ。会場 (ベニュー) / venue / 場所 / どこ。${KIND_NOTE[v.id]}\n` +
      `イベントカタログでセッションが多い部屋 (階 / 部屋): ${top.join('、')}。\n` +
      `${v.en} is one of the six re:Invent 2026 venues. Rooms with many sessions in the event catalog: ${top.join('; ')}. ` +
      'Complimentary campus shuttles connect venues that are not within walking distance (venues page).',
  );
}

add(
  'venues-overview', 're:Invent 2026 の会場一覧とキャンパス', U.venues, 'all', 'venue',
  `re:Invent 2026 の会場は 6 か所: Caesars Forum、Caesars Palace、Encore、MGM Grand、The Venetian、Wynn。ラスベガス・ストリップのほぼ全体に広がり、会場 (ベニュー) / キャンパス / venue / campus と呼ばれます。うち 4 つは宿泊もできるホテルで、Caesars Forum はプログラム専用の会場です。徒歩圏にない会場の間は、無料のキャンパスシャトルが走ります (re:Play 行きも同じ)。\n` +
    `公式の会場とホテルの配置図は、会場ページの Download から PDF で取得できます。宿泊専用のホテル (ARIA、Bellagio、Cosmopolitan など) にはシャトルは来ません。公式のホテルブロックは 2026-11-05 に終了しています。\n` +
    'The six venues are Caesars Forum, Caesars Palace, Encore, MGM Grand, The Venetian and Wynn. Complimentary shuttles run between venues that are not within walking distance. Sleeping-room-only hotels have no shuttle service.',
);

add(
  'between-venues', '会場間の移動時間とシャトル、モノレール', U.kbygy, 'all', 'transport',
  `セッションは複数のホテル (会場) で開かれるため、会場をまたぐときは 30〜45 分の余裕を見るよう公式ページが案内しています。移動 / 乗り換え / 会場間 / 歩く / 歩ける / 徒歩 / walk / transport。会場ごとの徒歩の所要時間は、確認した公式ページには載っていません。徒歩圏にない会場の間は無料のシャトルを使います。シャトルとモノレールは、有効なバッジがあれば無料です (モノレールは入口でバッジを見せます)。シャトルの時刻と停留所は AWS Events アプリと会場の案内表示で確認します。\n` +
    'Allow 30 to 45 minutes between venues. Shuttles and the Las Vegas Monorail are complimentary with a valid badge. Shuttle times and maps are in the AWS Events app and on-site signage.',
);

add(
  'shuttle-hours', 'シャトルの運行時間 (日別)', U.agenda, 'all', 'transport',
  `シャトル / shuttle の運行時間 / 動いている時間 / 始発 / 最終 (公式アジェンダ): 日曜 11/29 9:30〜20:30 (限定運行: Caesars Forum、MGM Grand、The Venetian)。月曜 11/30 6:00〜21:15。火曜 12/1 と水曜 12/2 は 6:00〜20:30。木曜 12/3 は 6:00〜17:45、re:Play 行きは 18:15〜23:00。金曜 12/4 は 6:30〜13:00 (限定運行: The Venetian と Wynn | Encore)。最新の時刻と停留所は AWS Events アプリか会場の案内表示で確認します。\n` +
    'Shuttle hours: Sun 9:30 AM-8:30 PM (limited), Mon 6:00 AM-9:15 PM, Tue-Wed 6:00 AM-8:30 PM, Thu 6:00 AM-5:45 PM plus re:Play shuttles 6:15-11:00 PM, Fri 6:30 AM-1:00 PM (limited).',
);

add(
  'shuttle-badge-rule', 'シャトルに乗る条件', U.faqs, 'all', 'transport',
  `シャトルに乗るには有効な re:Invent のバッジが必要です。シャトルは会議時間中、会場の間を連続して走ります。バッジを持っていればラスベガス・モノレールも無料です。車いすなどの配慮が必要な移動は、乗車の 1 時間以上前までに手配します (電話番号は後日案内、アクセシビリティサービスのページ)。\n` +
    'A valid re:Invent badge is required to ride shuttles. Shuttles run continuously during conference hours; badge holders ride the monorail free. Accessible transportation must be arranged at least one hour ahead.',
);

add(
  'badge-pickup', 'バッジ受け取りの場所と時間', U.agenda, 'all', 'registration',
  `バッジ受け取り (受付 / registration / badge pickup) の場所と時間 (公式アジェンダ): ハリー・リード国際空港 T1 と T3 は日曜 7:00〜23:59、月曜 7:00〜23:59。MGM Grand は日曜 10:00〜20:00、月曜 6:30〜21:00、火〜木 6:30〜20:00。The Venetian は日曜 10:00〜20:00、月曜 6:30〜17:30、火〜木 6:30〜20:00。受け取りには政府発行の写真付き ID が必要で、バッジは週を通して着用します (セッションと移動に必要)。\n` +
    'Badge pickup: Harry Reid Airport T1/T3, MGM Grand and The Venetian (Sunday and Monday, then MGM Grand and The Venetian through Thursday). Bring government-issued ID.',
);

add(
  'badge-tips', 'バッジ受け取りの準備 (顔写真と身分証)', U.kbygy, 'all', 'registration',
  `日曜か月曜にバッジを受け取ります (空港 T1/T3、MGM Grand、The Venetian)。政府発行の ID を持参します。登録ポータルに顔写真を事前にアップロードしておくと、受け取りが早くなります。バッジはセッションと re:Invent の交通機関に必要なので、週を通して着用します。\n` +
    'Upload your attendee photo in the registration portal beforehand to save time at badge pickup. Wear the badge all week: it is needed for sessions and re:Invent transportation. Pickup locations and hours are on the agenda page.',
);

add(
  'help-desk', 'ヘルプデスクの場所と時間', U.agenda, 'all', 'registration',
  `ヘルプデスク / help desk (公式アジェンダ): 日曜 10:00〜18:00 は Caesars Forum。月曜 6:30〜20:00 は Caesars Forum、Caesars Palace、Wynn | Encore。火〜木 6:30〜19:00 は同じ 3 会場。金曜 7:00〜12:30 は Wynn | Encore と The Venetian。バッジ受け取りの窓口 (MGM Grand、The Venetian) でも案内があります。\n` +
    'Help desks: Sunday at Caesars Forum; Mon-Thu at Caesars Forum, Caesars Palace and Wynn | Encore; Friday at Wynn | Encore and The Venetian.',
);

add(
  'content-hub', 'Content Hub (各会場の学習スペース)', U.kbygy, 'all', 'venue',
  `各会場に Content Hub があり、サイレントブレイクアウトセッションや同時中継を見られます。会場によっては、セルフペースのラボ、ビルダーのトーク、ミートアップもあります。セッションの合間の空き時間に近くで学べます。どの会場にも置かれているので、会場の移動の前後に立ち寄れます。ミートアップがあることもあります。\n` +
    'Every venue has a Content Hub with silent breakout sessions and simulcasts; some venues also have self-paced labs, builders talks or meetups.',
);

add(
  'mobile-app', '公式アプリ AWS Events (マップ・シャトル・AI アシスタント)', U.app, 'all', 'app',
  `re:Invent 公式アプリ / イベントアプリ: 公式の AWS Events アプリ (iOS / Android) は、おすすめセッション、スケジュール管理、キャンパスの屋内マップとターンバイターンのナビ、シャトル時刻、AI アシスタント (セッション、日程、講演者、会場の質問) を提供します。会場内の場所と最新情報は、このアプリで確認してください。渡航前にダウンロードします。\n` +
    'The AWS Events app has indoor maps, turn-by-turn wayfinding, shuttle times and an AI assistant for sessions, schedules, speakers and venues. Download it before you arrive.',
);

add(
  'expo-overview', 'Expo (展示会場) の概要とゾーン', U.expo, 'venetian', 'expo',
  `Expo (展示 / 展示会場 / エキスポ) は 450 以上の AWS 専門家とパートナーが集まる展示です。月曜 11/30 16:00 に開場し (Welcome Reception)、木曜 12/3 まで毎日開きます。AWS が運営するゾーン: AWS Village (新機能のハンズオン)、Lightning Talks (20 分の事例、予約不要)、Industry Zone、Builder Zone、Global Impact Zone、Partner Advantage Zone。スポンサー企業 440 社以上が自社のデモを出展します (ブース / booth)。\n` +
    'The Expo opens Monday Nov 30 at 4:00 PM and runs daily through Thursday Dec 3. AWS-managed zones: AWS Village, Lightning Talks, Industry Zone, Builder Zone, Global Impact Zone, Partner Advantage Zone. 440+ sponsors have booths.',
);

const expoRooms = new Set(catalog.filter((e) => e.type === 'expo' || /Expo/.test(e.room)).map((e) => e.room));
add(
  'expo-location', 'Expo の開催場所 (The Venetian)', U.catalog, 'venetian', 'expo',
  `Expo の会場: イベントカタログでは Expo のプログラム (AWS Village、Builder Zone、Industry Zone など) は The Venetian の Level 2、Hall B に載っています。Expo Lower Foyer と Expo Upper Foyer (Level 1) には AWS Merch Store と Wishing Booths があります。Expo の場所 / 待ち合わせ場所 / 展示会場 / どこ。\n` +
    `Catalog rooms for Expo items: ${[...expoRooms].slice(0, 6).join('; ')}. The Expo is at The Venetian, Level 2, Hall B in the event catalog.`,
);

add(
  'expo-hours', 'Expo の開場時間 (日別)', U.agenda, 'venetian', 'expo',
  `Expo の開場時間 (公式アジェンダ、The Venetian): 月曜 11/30 16:00〜19:00 (Welcome Reception、420 以上のスポンサーとブース)。火曜 12/1 10:00〜18:00。水曜 12/2 10:00〜18:00 (Happy hour in Expo は 16:30〜18:00)。木曜 12/3 10:00〜16:00 (最終日)。金曜 12/4 は Expo は開きません。開場時間 / 営業時間 / 何時まで。\n` +
    'Expo hours: Mon 4-7 PM (Welcome Reception), Tue 10 AM-6 PM, Wed 10 AM-6 PM (happy hour 4:30-6 PM), Thu 10 AM-4 PM. No Expo on Friday.',
);

add(
  'booth-location', 'ブースの場所 (ブース番号と会場内の位置の公開状況)', U.sponsors, 'venetian', 'booth',
  `ブース / booth の位置 / ブース番号 / 出展者 / 待ち合わせ: 公式のスポンサー一覧 (企業名と階級 Emerald、Diamond、Platinum、Gold、Bronze、Showcase、合計 434 社) には、企業名と紹介文だけが載っていて、ブース番号は載っていません。ブース番号と Expo 内の位置を対応づけた図や表は、確認した公式ページ (Expo、スポンサー、会場、アジェンダ、FAQ) では公開されていません。ブース番号や企業名から個々のブースの場所は分かりません。Expo 自体は The Venetian の Level 2、Hall B にあります (イベントカタログ)。\n` +
    'No public mapping from booth numbers or exhibitor names to positions inside the Expo hall was found. The official sponsor list shows names, tiers and descriptions only, with no booth numbers.',
);

add(
  'booth-find-in-app', 'ブースや会場内の場所を探す方法 (公式アプリのマップ)', U.app, 'all', 'booth',
  `ブース / 会場内の場所 / 待ち合わせ場所を探すには、公式の AWS Events アプリ (iOS / Android) を使います。アプリには、キャンパスの屋内マップ、ターンバイターンの道案内 (ウェイファインディング)、シャトルの時刻があります (公式のアプリのページより)。会場に着く前にダウンロードし、現地では最新のマップをアプリで確認してください。\n` +
    'Use the AWS Events app to find your way: indoor maps, turn-by-turn wayfinding and shuttle times for the re:Invent campus.',
);

add(
  'customer-showcase', 'Customer Showcase (カスタマーショーケース) の場所と時間', U.showcase, 'caesars-forum', 'showcase',
  `Customer Showcase (カスタマーショーケース) は、顧客企業が実装と成果を紹介するスペースで、Caesars Forum にあります (イベントカタログでは Level 1 の Summit 216)。日曜 11:30〜18:00、月曜 8:30〜17:30、火〜木 8:30〜17:30 (公式アジェンダ)。Showcase Theater では 4 日間、フロンティア AI やロボティクスなどの対談があります。Expo (The Venetian) とは別の会場です。\n` +
    'The Customer Showcase is at Caesars Forum (catalog: Level 1, Summit 216), a different venue from the Expo at The Venetian.',
);

// keynotes (rooms from the catalog, times from the keynotes page)
const keynotes = events.filter((e) => e.type === 'keynote').sort((a, b) => a.start.localeCompare(b.start));
const hm = (iso) => iso.slice(11, 16);
const md = (iso) => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;
add(
  'keynotes', '基調講演 (キーノート) の日時と会場', U.keynotes, 'venetian', 'keynote',
  `基調講演 / keynote は 5 本。会場はすべて The Venetian (Level 2、Ballroom E) で、オンライン配信もあります。\n` +
    keynotes.map((k) => `${md(k.start)} ${hm(k.start)}〜${hm(k.end)} ${k.title}`).join('\n') +
    `\nFive keynotes, all in ${keynotes[0]?.room ?? 'The Venetian'} per the event catalog; times per the keynotes page.`,
);

add(
  'receptions', 'レセプション、ハッピーアワー、re:Play', U.agenda, 'all', 'event',
  `Expo Welcome Reception: 月曜 11/30 16:00〜19:00、The Venetian。Happy hour in Expo: 水曜 12/2 16:30〜18:00、The Venetian。ネットワーキングレセプション: 火曜 12/1 18:00〜20:00 は Caesars Palace と The Venetian、水曜 12/2 18:00〜20:00 は Caesars Palace、The Venetian、Wynn | Encore。re:Play パーティー: 木曜 12/3 18:30〜22:30、Allegiant Stadium (専用シャトルあり)。\n` +
    'Welcome Reception Mon 4-7 PM (Venetian); Expo happy hour Wed 4:30-6 PM; networking receptions Tue and Wed 6-8 PM; re:Play Thu 6:30-10:30 PM at Allegiant Stadium.',
);

add(
  'meals', '食事とスナック', U.faqs, 'all', 'faq',
  `会議のフル日程の日は、朝食、昼食、スナックが提供されます。料理にはアレルゲン (乳、グルテン、ナッツ、甲殻類、卵、ピーナッツ、大豆、アルコール) とベジタリアン / ビーガンの表示があります。コーシャとハラルは数に限りがあり、事前注文はカスタマーサポートに連絡します。\n` +
    'Breakfast, lunch and snacks are served on full conference days. Dishes are labeled with allergens (dairy, gluten, tree nuts, shellfish, eggs, peanuts, soy, alcohol) and vegetarian or vegan. Halal and kosher meals are available while supplies last; contact customer support to pre-order.',
);

add(
  'support-contact', '問い合わせ先とアクセシビリティ', U.faqs, 'all', 'faq',
  `カスタマーサポートのメールは awsreinvent-support@amazon.com で、1 営業日以内に返信があります。アクセシビリティサービスのページから配慮の依頼ができます。スポンサーシップの問い合わせは reinvent-sponsorship@amazon.com です。\n` +
    'Customer support: awsreinvent-support@amazon.com, with a reply within one business day. Accessibility services can be requested before and during the event on the accessibility services page. Sponsorship questions go to reinvent-sponsorship@amazon.com.',
);

add(
  'travel-checklist', '持ち物と現地での準備', U.kbygy, 'all', 'faq',
  `公式の持ち物リスト: 顔写真のアップロード、AWS Events アプリ、歩き慣れた靴と予備の靴 (シャトルがあっても歩く距離は長い)、重ね着、モバイルバッテリー、水筒 (空気が乾燥)、スナック、お土産を入れる余白。\n` +
    'Checklist from the official page: attendee photo uploaded to the registration portal, the AWS Events app on iOS or Android, broken-in shoes plus a second pair, layers, a portable charger, a refillable water bottle (the Las Vegas air is dry), snacks, and room for swag.',
);

add(
  'schedule-overview', '1 週間の流れ (日別の概要)', U.agenda, 'all', 'schedule',
  `日曜 11/29: バッジ受け取り、Caesars Forum と The Venetian でキックオフ、Customer Showcase。月曜 11/30: セッション開始 (8:00〜17:30)、16:00 に Expo の Welcome Reception、19:30 に Developer Keynote。火曜 12/1: CEO Keynote 8:30、Expo 10:00〜18:00。水曜 12/2: Data & AI Keynote 8:30、Partner Keynote 15:00、Expo のハッピーアワー。木曜 12/3: Technical Innovations Keynote、Expo 10:00〜16:00、夜は re:Play。金曜 12/4: Wynn | Encore と The Venetian で午前のみ (8:00〜12:30)。\n` +
    'Week at a glance: Sun badge pickup and kickoff; Mon sessions start, Expo opens 4 PM, Developer Keynote 7:30 PM; Tue CEO keynote; Wed Data & AI and Partner keynotes; Thu Technical Innovations keynote and re:Play; Fri morning sessions only.',
);

add(
  'sunday-friday', '日曜と金曜のスケジュール', U.agenda, 'all', 'schedule',
  `日曜 11/29: キックオフ活動 10:00〜18:00 (Caesars Forum と The Venetian、バッジ受け取り、SWAG、ヘルプデスク)。シャトルは限定運行。Customer Showcase 11:30〜18:00。金曜 12/4 (最終日): セッション 8:00〜12:30 は The Venetian と Wynn | Encore のみ。ヘルプデスク 7:00〜12:30、シャトル 6:30〜13:00 (限定運行)。\n` +
    'Sunday: kickoff at Caesars Forum and The Venetian. Friday: sessions 8:00 AM-12:30 PM at The Venetian and Wynn | Encore only.',
);

add(
  'session-hours', 'セッションの開催時間と場所 (月〜木)', U.agenda, 'all', 'schedule',
  `セッション (Session content): 月曜 11/30 8:00〜17:30、火曜 12/1 11:30〜17:30 (午前は CEO Keynote)、水曜と木曜 8:00〜17:30。会場は Caesars Forum、Caesars Palace、MGM Grand、The Venetian、Wynn | Encore の全会場。セルフペース学習は Caesars Forum、Caesars Palace、The Venetian。会場をまたぐ移動の時間を見込みます。個別のセッションの部屋はイベントカタログまたはこのアプリのイベントタブで確認します。\n` +
    'Sessions run Mon 8:00-17:30, Tue 11:30-17:30, Wed-Thu 8:00-17:30 across all five venue groups.',
);

add(
  'meetup-guidance', '同伴者との待ち合わせ (会場が複数ある点)', U.venues, 'all', 'meetup',
  `待ち合わせ / 合流 / 集合 / meet up: re:Invent 2026 の会場は 6 か所 (Caesars Forum、Caesars Palace、Encore、MGM Grand、The Venetian、Wynn) に分かれ、ラスベガス・ストリップのほぼ全体に広がっています。徒歩圏にない会場の間は無料のキャンパスシャトルで移動します。会場が違うと合流に時間がかかるため、同伴者とまず「どの会場か」を決めます。宿泊専用のホテルとの間にシャトルはありません。\n` +
    'Meet-up: re:Invent is spread over six venues along the Strip. Complimentary campus shuttles run between venues that are not within walking distance, and there is no shuttle to sleeping-room-only hotels. Agree on the venue first.',
);

// ---------- optional: exhibitor names (for the clarification check; no booth numbers exist on the page) ----------
let exhibitors = [];
const sponsorsFile = opt('--sponsors');
if (sponsorsFile) {
  const lines = fs.readFileSync(sponsorsFile, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
  const tiers = new Set(['Emerald', 'Diamond', 'Platinum', 'Gold', 'Bronze', 'Showcase']);
  for (let i = 0; i < lines.length - 1; i++) {
    if (tiers.has(lines[i]) && lines[i + 1] && !tiers.has(lines[i + 1]) && !['Filter', 'Sort'].includes(lines[i + 1]) && lines[i + 1].length < 80) exhibitors.push(lines[i + 1]);
  }
  exhibitors = [...new Set(exhibitors)];
  console.log('exhibitors', exhibitors.length);
} else if (fs.existsSync(path.join(infra, 'knowledge/venue/exhibitors.json'))) {
  exhibitors = JSON.parse(fs.readFileSync(path.join(infra, 'knowledge/venue/exhibitors.json'), 'utf8'));
}

// ---------- write ----------
const docDir = path.join(infra, 'knowledge/venue/docs');
fs.rmSync(docDir, { recursive: true, force: true });
fs.mkdirSync(docDir, { recursive: true });
for (const d of docs) {
  if (d.body.length < 300 || d.body.length > 1500) console.warn(`size ${d.body.length} out of 300-1500: ${d.id}`);
  const fm = `---\ntitle: ${d.title}\nurl: ${d.url}\nretrieved: ${RETRIEVED}\nvenue: ${d.venue}\nkind: ${d.kind}\n---\n`;
  fs.writeFileSync(path.join(docDir, `${d.id}.md`), `${fm}\n${d.body}\n`);
}
fs.writeFileSync(path.join(infra, 'knowledge/venue/exhibitors.json'), `${JSON.stringify(exhibitors)}\n`);
const index = { retrieved: RETRIEVED, docs: docs.map(({ id, title, url, venue, kind, body }) => ({ id, title, url, venue, kind, text: body })), exhibitors };
fs.writeFileSync(path.join(infra, 'lambda/ask/venue-index.json'), `${JSON.stringify(index)}\n`);
const urls = [...new Set(docs.map((d) => d.url))].sort();
fs.writeFileSync(path.join(infra, '../web/src/data/venueSources.json'), `${JSON.stringify(urls, null, 2)}\n`);
console.log(`wrote ${docs.length} docs, ${urls.length} source urls, retrieved ${RETRIEVED}`);
