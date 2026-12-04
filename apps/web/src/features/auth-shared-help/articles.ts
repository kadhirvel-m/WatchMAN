/**
 * Help-centre articles (static:help-articles). Bundled with the app so they also work offline. Each article names who
 * it is for (`audience`), and optionally a vertical; `ta` may be missing, in which case the page shows English with a
 * notice. Content, not UI copy: it lives here rather than in the message files.
 */
export type Audience = 'owner' | 'manager' | 'staff' | 'dealer' | 'technician' | 'everyone';
export type HelpCategory = 'start' | 'alerts' | 'cameras' | 'account' | 'billing' | 'privacy' | 'install';
export interface ArticleText {
  title: string;
  summary: string;
  sections: { heading: string; body: string[] }[];
}
export interface HelpArticle {
  slug: string;
  category: HelpCategory;
  audience: Audience[];
  vertical?: 'jewellery' | 'logistics';
  minutes: number;
  updated: string;
  keywords: string[];
  en: ArticleText;
  ta?: ArticleText;
}

export const HELP_CATEGORIES: HelpCategory[] = ['start', 'alerts', 'cameras', 'account', 'billing', 'privacy', 'install'];

export const ARTICLES: HelpArticle[] = [
  {
    slug: 'whatsapp-alerts',
    category: 'alerts',
    audience: ['everyone'],
    minutes: 3,
    updated: '2026-11-18',
    keywords: ['whatsapp', 'alert', 'clip', 'acknowledge', 'வாட்ஸ்அப்', 'எச்சரிக்கை', 'ஒப்புதல்'],
    en: {
      title: 'How WhatsApp alerts work',
      summary: 'What an alert message contains, how to respond with one tap, and what happens if nobody answers.',
      sections: [
        { heading: 'What you receive', body: ['Each alert arrives as a WhatsApp message with a short clip, the camera and site name, and buttons: “OK, seen”, “False alarm” and “Call me”.', 'Critical alerts also ring you with an automated voice call until someone responds.'] },
        { heading: 'Responding', body: ['Tap a button in WhatsApp, or open the alert in the panel. Your response is recorded with your name and the time, and the alert stops escalating.'] },
        { heading: 'If nobody responds', body: ['The alert escalates to the next person in your escalation chain after the delay your owner set (2 minutes by default for critical alerts).'] },
      ],
    },
    ta: {
      title: 'வாட்ஸ்அப் எச்சரிக்கைகள் எப்படி வேலை செய்கின்றன',
      summary: 'எச்சரிக்கைச் செய்தியில் என்ன இருக்கும், ஒரே தொடுதலில் எப்படிப் பதிலளிப்பது, யாரும் பதிலளிக்காவிட்டால் என்ன நடக்கும்.',
      sections: [
        { heading: 'உங்களுக்கு என்ன வரும்', body: ['ஒவ்வொரு எச்சரிக்கையும் சிறிய வீடியோ, கேமரா மற்றும் இடத்தின் பெயர், “சரி, பார்த்தேன்”, “தவறான எச்சரிக்கை”, “என்னை அழை” பொத்தான்களுடன் வாட்ஸ்அப் செய்தியாக வரும்.', 'மிக முக்கிய எச்சரிக்கைகளுக்கு, யாராவது பதிலளிக்கும் வரை தானியங்கு குரல் அழைப்பும் வரும்.'] },
        { heading: 'பதிலளித்தல்', body: ['வாட்ஸ்அப்பில் பொத்தானைத் தொடுங்கள், அல்லது பேனலில் எச்சரிக்கையைத் திறங்கள். உங்கள் பதில் பெயரும் நேரமும் சேர்த்துப் பதிவாகும்; எச்சரிக்கை மேலும் உயர்த்தப்படாது.'] },
        { heading: 'யாரும் பதிலளிக்காவிட்டால்', body: ['உரிமையாளர் அமைத்த தாமதத்துக்குப் பின் (மிக முக்கிய எச்சரிக்கைக்கு இயல்பாக 2 நிமிடம்) உயர்த்தல் வரிசையில் அடுத்தவருக்கு எச்சரிக்கை செல்லும்.'] },
      ],
    },
  },
  {
    slug: 'tray-alerts',
    category: 'alerts',
    audience: ['owner', 'manager', 'staff'],
    vertical: 'jewellery',
    minutes: 4,
    updated: '2026-11-25',
    keywords: ['tray', 'counter', 'jewellery', 'gold', 'தட்டு', 'கவுண்டர்', 'நகை', 'தங்கம்'],
    en: {
      title: 'Tray-out and counter alerts for jewellery shops',
      summary: 'Why WatchMAN alerts when a tray stays out too long or a customer is alone with an open tray, and how to tune it.',
      sections: [
        { heading: 'What is detected', body: ['Overhead counter cameras watch the trays. WatchMAN alerts when a tray is out longer than your limit (10 minutes by default) or when a customer is at an open tray with no staff behind the counter.'] },
        { heading: 'Reducing false alarms', body: ['Mark false alarms with the button in WhatsApp: WatchMAN learns your counters during the 14-day shadow period. Owners can change the limit per counter in Rules.'] },
      ],
    },
    ta: {
      title: 'நகைக்கடைகளுக்கான தட்டு மற்றும் கவுண்டர் எச்சரிக்கைகள்',
      summary: 'தட்டு அதிக நேரம் வெளியே இருந்தாலோ, திறந்த தட்டுடன் வாடிக்கையாளர் தனியாக இருந்தாலோ WatchMAN ஏன் எச்சரிக்கிறது, அதை எப்படிச் சரிசெய்வது.',
      sections: [
        { heading: 'எது கண்டறியப்படுகிறது', body: ['கவுண்டருக்கு மேலுள்ள கேமராக்கள் தட்டுகளைக் கவனிக்கின்றன. தட்டு உங்கள் வரம்பைவிட (இயல்பாக 10 நிமிடம்) அதிக நேரம் வெளியே இருந்தாலோ, கவுண்டருக்குப் பின் பணியாளர் இல்லாமல் திறந்த தட்டருகே வாடிக்கையாளர் இருந்தாலோ எச்சரிக்கை வரும்.'] },
        { heading: 'தவறான எச்சரிக்கைகளைக் குறைக்க', body: ['வாட்ஸ்அப் பொத்தானால் தவறான எச்சரிக்கைகளைக் குறியுங்கள்: 14 நாள் சோதனைக் காலத்தில் WatchMAN உங்கள் கவுண்டர்களைக் கற்றுக்கொள்ளும். விதிகள் பகுதியில் ஒவ்வொரு கவுண்டருக்கும் வரம்பை உரிமையாளர் மாற்றலாம்.'] },
      ],
    },
  },
  {
    slug: 'dock-and-gate',
    category: 'alerts',
    audience: ['owner', 'manager', 'staff'],
    vertical: 'logistics',
    minutes: 4,
    updated: '2026-11-20',
    keywords: ['dock', 'gate', 'truck', 'anpr', 'lr', 'லாரி', 'வாயில்', 'டாக்'],
    en: {
      title: 'Gate, dock and truck alerts for warehouses',
      summary: 'Number-plate reading at the gate, dock idle time, trucks without an LR, and smoke near the docks.',
      sections: [
        { heading: 'At the gate', body: ['The gate camera reads number plates (including HSRP plates at night with IR). Unknown trucks and trucks that stay beyond your detention limit raise an alert.'] },
        { heading: 'At the docks', body: ['WatchMAN alerts when a dock is occupied without a matching LR or shipment, when loading stops for too long, and on smoke or fire near the docks.'] },
      ],
    },
    ta: {
      title: 'கிடங்குகளுக்கான வாயில், டாக், லாரி எச்சரிக்கைகள்',
      summary: 'வாயிலில் எண் பலகை வாசிப்பு, டாக் செயலற்ற நேரம், LR இல்லாத லாரிகள், டாக் அருகே புகை.',
      sections: [
        { heading: 'வாயிலில்', body: ['வாயில் கேமரா எண் பலகைகளை வாசிக்கும் (இரவில் IR மூலம் HSRP பலகைகளும்). தெரியாத லாரிகளுக்கும், நிறுத்த வரம்பைத் தாண்டி நிற்கும் லாரிகளுக்கும் எச்சரிக்கை வரும்.'] },
        { heading: 'டாக்குகளில்', body: ['பொருந்தும் LR அல்லது சரக்கு இல்லாமல் டாக் நிரம்பியிருந்தால், ஏற்றுதல் நீண்ட நேரம் நின்றால், டாக் அருகே புகை அல்லது தீ தெரிந்தால் WatchMAN எச்சரிக்கும்.'] },
      ],
    },
  },
  {
    slug: 'camera-offline',
    category: 'cameras',
    audience: ['owner', 'manager', 'technician', 'dealer'],
    minutes: 5,
    updated: '2026-11-12',
    keywords: ['offline', 'camera', 'dvr', 'power', 'internet', 'கேமரா', 'இணைப்பு', 'மின்சாரம்'],
    en: {
      title: 'A camera shows offline or tampered',
      summary: 'Quick checks for power, network and the DVR before you call your dealer.',
      sections: [
        { heading: 'Check in this order', body: ['1. Is the DVR powered and its screen showing the camera? 2. Is the shop internet working? 3. Was the camera covered, moved or sprayed? The tamper alert includes a before/after still.'] },
        { heading: 'Still offline?', body: ['Open Help › Contact support with the camera name. Your dealer gets the same ticket and can see the camera health history.'] },
      ],
    },
    ta: {
      title: 'கேமரா இணைப்பில் இல்லை அல்லது சேதப்படுத்தப்பட்டதாகக் காட்டுகிறது',
      summary: 'டீலரை அழைக்கும் முன் மின்சாரம், நெட்வொர்க், DVR ஆகியவற்றை விரைவாகச் சரிபாருங்கள்.',
      sections: [
        { heading: 'இந்த வரிசையில் சரிபாருங்கள்', body: ['1. DVR-க்கு மின்சாரம் உள்ளதா, அதன் திரையில் கேமரா தெரிகிறதா? 2. கடையின் இணையம் வேலை செய்கிறதா? 3. கேமரா மூடப்பட்டதா, நகர்த்தப்பட்டதா, ஸ்ப்ரே அடிக்கப்பட்டதா? சேதப்படுத்தல் எச்சரிக்கையில் முன்/பின் படம் இருக்கும்.'] },
        { heading: 'இன்னும் இணைப்பில் இல்லையா?', body: ['உதவி › ஆதரவைத் தொடர்புகொள்ள பகுதியில் கேமரா பெயருடன் கோரிக்கை எழுப்புங்கள். அதே கோரிக்கை உங்கள் டீலருக்கும் செல்லும்; கேமரா நிலை வரலாற்றை அவர் பார்க்கலாம்.'] },
      ],
    },
  },
  {
    slug: 'add-staff',
    category: 'account',
    audience: ['owner'],
    minutes: 3,
    updated: '2026-10-30',
    keywords: ['invite', 'staff', 'user', 'role', 'அழைப்பு', 'பணியாளர்', 'பங்கு'],
    en: {
      title: 'Invite staff and choose what they can see',
      summary: 'Roles for managers, counter staff and auditors, and how to limit someone to one branch.',
      sections: [
        { heading: 'Invite', body: ['Go to Users & roles › Invite. Enter their mobile number or email, pick a role and, for managers, the branch. They get a WhatsApp or email link valid for 7 days.'] },
        { heading: 'Roles', body: ['Owner: everything. Site manager: their branch, including rules and staff. Viewer: live view and alerts only. Auditor: read-only, including the audit log.'] },
      ],
    },
    ta: {
      title: 'பணியாளர்களை அழைத்து, அவர்கள் பார்ப்பதைத் தேர்வுசெய்யுங்கள்',
      summary: 'மேலாளர், கவுண்டர் பணியாளர், தணிக்கையாளர் பங்குகள்; ஒருவரை ஒரு கிளைக்கு மட்டும் வரம்பிடுவது எப்படி.',
      sections: [
        { heading: 'அழைப்பு', body: ['பயனர்கள் & பங்குகள் › அழை பகுதிக்குச் செல்லுங்கள். மொபைல் எண் அல்லது மின்னஞ்சல் கொடுத்து, பங்கைத் தேர்ந்தெடுங்கள்; மேலாளர்களுக்குக் கிளையையும். 7 நாள் செல்லும் இணைப்பு வாட்ஸ்அப் அல்லது மின்னஞ்சலில் போகும்.'] },
        { heading: 'பங்குகள்', body: ['உரிமையாளர்: அனைத்தும். இட மேலாளர்: தன் கிளை, விதிகள் மற்றும் பணியாளர்கள் உட்பட. பார்வையாளர்: நேரலை மற்றும் எச்சரிக்கைகள் மட்டும். தணிக்கையாளர்: படிக்க மட்டும், தணிக்கைப் பதிவு உட்பட.'] },
      ],
    },
  },
  {
    slug: 'two-step-verification',
    category: 'account',
    audience: ['everyone'],
    minutes: 3,
    updated: '2026-11-02',
    keywords: ['mfa', '2fa', 'otp', 'authenticator', 'password', 'இரண்டு-படி', 'கடவுச்சொல்', 'குறியீடு'],
    en: {
      title: 'Two-step verification and lost phones',
      summary: 'Why owners and managers need an authenticator app, and how to get back in if you lose your phone.',
      sections: [
        { heading: 'Why', body: ['Accounts that can watch live video or export evidence need a second step, so a leaked password alone is not enough.'] },
        { heading: 'Lost phone', body: ['Use a recovery code if you saved one. Staff ask their owner to reset two-step verification; owners contact WatchMAN support and we verify you on a call first.'] },
      ],
    },
    ta: {
      title: 'இரண்டு-படிச் சரிபார்ப்பும் தொலைந்த போனும்',
      summary: 'உரிமையாளர்களுக்கும் மேலாளர்களுக்கும் அங்கீகரிப்பு ஆப் ஏன் தேவை, போன் தொலைந்தால் மீண்டும் நுழைவது எப்படி.',
      sections: [
        { heading: 'ஏன்', body: ['நேரலை வீடியோ பார்க்கவோ சான்றை ஏற்றுமதி செய்யவோ முடியும் கணக்குகளுக்கு இரண்டாம் படி தேவை; கசிந்த கடவுச்சொல் மட்டும் போதாது.'] },
        { heading: 'போன் தொலைந்தால்', body: ['சேமித்த மீட்புக் குறியீடு இருந்தால் பயன்படுத்துங்கள். பணியாளர்கள் உரிமையாளரிடம் மீட்டமைக்கக் கேட்கலாம்; உரிமையாளர்கள் WatchMAN ஆதரவைத் தொடர்புகொண்டால், அழைப்பில் அடையாளத்தைச் சரிபார்த்து உதவுவோம்.'] },
      ],
    },
  },
  {
    slug: 'billing-autopay',
    category: 'billing',
    audience: ['owner'],
    minutes: 2,
    updated: '2026-11-28',
    keywords: ['upi', 'autopay', 'invoice', 'gst', 'payment', 'கட்டணம்', 'விலைப்பட்டியல்'],
    en: {
      title: 'UPI AutoPay, invoices and GST',
      summary: 'When you are charged, where to find GST invoices, and what happens if a payment fails.',
      sections: [
        { heading: 'Charges', body: ['Plans are billed monthly per camera. UPI AutoPay collects on the 5th; you get a WhatsApp reminder two days before.'] },
        { heading: 'If a payment fails', body: ['Monitoring continues for a 7-day grace period. After that the account becomes read-only until the bill is paid; critical alerts are never switched off.'] },
      ],
    },
    ta: {
      title: 'UPI AutoPay, விலைப்பட்டியல்கள், GST',
      summary: 'எப்போது கட்டணம் வசூலிக்கப்படும், GST விலைப்பட்டியல் எங்கே, கட்டணம் தோல்வியுற்றால் என்ன நடக்கும்.',
      sections: [
        { heading: 'கட்டணங்கள்', body: ['திட்டங்கள் கேமரா ஒன்றுக்கு மாதாந்திரமாகக் கணக்கிடப்படும். UPI AutoPay 5-ஆம் தேதி வசூலிக்கும்; இரண்டு நாள் முன் வாட்ஸ்அப் நினைவூட்டல் வரும்.'] },
        { heading: 'கட்டணம் தோல்வியுற்றால்', body: ['7 நாள் சலுகைக் காலத்தில் கண்காணிப்பு தொடரும். அதன் பின் கட்டணம் செலுத்தும் வரை கணக்கு படிக்க-மட்டும் ஆகும்; மிக முக்கிய எச்சரிக்கைகள் ஒருபோதும் நிறுத்தப்படாது.'] },
      ],
    },
  },
  {
    slug: 'privacy-signage',
    category: 'privacy',
    audience: ['owner', 'manager'],
    minutes: 4,
    updated: '2026-11-08',
    keywords: ['dpdp', 'privacy', 'signage', 'consent', 'data request', 'தனியுரிமை', 'அறிவிப்புப் பலகை'],
    en: {
      title: 'CCTV signage and privacy requests (DPDP Act)',
      summary: 'What your CCTV notice must say, the QR code for privacy requests, and how fast you must respond.',
      sections: [
        { heading: 'Signage', body: ['Display the WatchMAN CCTV notice at every entrance, in Tamil and English. Its QR code lets visitors and staff ask for access to, or deletion of, footage about them.'] },
        { heading: 'Responding', body: ['Requests arrive in Privacy › Data requests with a due date. WatchMAN helps you find the clips and records every step for your compliance file.'] },
      ],
    },
    ta: {
      title: 'CCTV அறிவிப்புப் பலகையும் தனியுரிமைக் கோரிக்கைகளும் (DPDP சட்டம்)',
      summary: 'உங்கள் CCTV அறிவிப்பில் என்ன இருக்க வேண்டும், தனியுரிமைக் கோரிக்கைக்கான QR குறியீடு, எவ்வளவு விரைவாகப் பதிலளிக்க வேண்டும்.',
      sections: [
        { heading: 'அறிவிப்புப் பலகை', body: ['ஒவ்வொரு நுழைவாயிலிலும் WatchMAN CCTV அறிவிப்பைத் தமிழிலும் ஆங்கிலத்திலும் வையுங்கள். அதன் QR குறியீடு மூலம் வருகையாளர்களும் பணியாளர்களும் தங்களைப் பற்றிய காட்சிகளைப் பார்க்கவோ நீக்கவோ கேட்கலாம்.'] },
        { heading: 'பதிலளித்தல்', body: ['கோரிக்கைகள் தனியுரிமை › தரவுக் கோரிக்கைகள் பகுதியில் கெடு தேதியுடன் வரும். காட்சிகளைக் கண்டறிய WatchMAN உதவும்; ஒவ்வொரு படியும் உங்கள் இணக்கக் கோப்புக்காகப் பதிவாகும்.'] },
      ],
    },
  },
  {
    slug: 'connector-install',
    category: 'install',
    audience: ['technician', 'dealer', 'owner'],
    minutes: 6,
    updated: '2026-11-15',
    keywords: ['connector', 'wireguard', 'dvr', 'rtsp', 'port', 'install', 'நிறுவல்', 'இணைப்பி'],
    en: {
      title: 'Connect a DVR that is not reachable from the internet',
      summary: 'Use the WatchMAN connector box when the DVR has no public IP or the ISP blocks ports.',
      sections: [
        { heading: 'When you need it', body: ['If the DVR test in setup says “not reachable”, the shop network is behind CGNAT or a firewall. Do not open router ports; use the connector instead.'] },
        { heading: 'Steps', body: ['Plug the connector into the shop LAN and power. It dials out to WatchMAN over an encrypted tunnel. In setup choose “WatchMAN connector”, enter its code from the sticker, then rerun discovery.'] },
      ],
    },
  },
];

export const findArticle = (slug: string) => ARTICLES.find((a) => a.slug === slug) ?? null;
