export type CheckinLocale = 'en' | 'ja' | 'zh-TW' | 'zh-CN' | 'ko';

export const CHECKIN_LOCALES: Array<{ code: CheckinLocale; label: string }> = [
  { code: 'en', label: 'EN' },
  { code: 'ja', label: '日本語' },
  { code: 'zh-TW', label: '繁體' },
  { code: 'zh-CN', label: '简体' },
  { code: 'ko', label: '한국어' },
];

export interface CheckinStrings {
  brandTitle: string;
  pageTitle: string;
  trustBadge: string;
  noPaymentNote: string;
  legalBasisShort: string;
  webviewTip: string;
  loadingSession: string;
  fallbackTitle: string;
  fallbackSubtitle: string;
  codeLabel: string;
  codePlaceholder: string;
  checkinDateLabel: string;
  continueBtn: string;
  lookupError: string;
  expiredTitle: string;
  expiredSubtitle: string;
  emergencyLabel: string;
  stayLabel: string;
  nightsSuffix: string;
  guestsLabel: string;
  addGuestBtn: string;
  removeGuestBtn: string;
  guestCardTitle: string;
  residencyLabel: string;
  residencyJp: string;
  residencyOverseas: string;
  residencyJpHint: string;
  residencyOverseasHint: string;
  nationalityLabel: string;
  nationalityPlaceholder: string;
  fullNameLabel: string;
  fullNamePlaceholder: string;
  addressLabel: string;
  addressPlaceholder: string;
  contactLabel: string;
  contactPlaceholder: string;
  passportNoLabel: string;
  passportNoPlaceholder: string;
  passportPhotoLabel: string;
  passportUploadBtn: string;
  passportReplaceBtn: string;
  passportUploading: string;
  passportUploaded: string;
  passportFramingHint: string;
  passportNotRequired: string;
  reviewBtn: string;
  reviewTitle: string;
  reviewSubtitle: string;
  backToEditBtn: string;
  submitBtn: string;
  submittingBtn: string;
  consentText: string;
  consentRequiredError: string;
  completeTitle: string;
  completeBody: string;
  completeSubnote: string;
  alreadySubmittedBadge: string;
  verifiedBadge: string;
  submittedGuestsLabel: string;
  resubmitBtn: string;
  verifiedLockNote: string;
  errNationality: string;
  errFullName: string;
  errAddress: string;
  errContact: string;
  errPassportNo: string;
  errPassportFile: string;
  errHeicUnsupported: string;
  errFileTooLarge: string;
  errFileTooSmall: string;
  errFileType: string;
  errBlankImage: string;
  errUploadFailed: string;
  errSubmitFailed: string;
}

export const CHECKIN_STRINGS: Record<CheckinLocale, CheckinStrings> = {
  en: {
    brandTitle: 'HOKKAIDO SEASONS',
    pageTitle: 'Pre-Arrival Guest Check-In',
    trustBadge: 'Official Guest Registration · No payment required',
    noPaymentNote: 'We never ask for credit cards or payment on this page.',
    legalBasisShort: 'Required by Japan Hotel Business Act (Ryokan-gyo Law Art. 6). Encrypted & stored privately.',
    webviewTip: 'Using an app browser? If photo upload stalls, open this link in Safari or Chrome.',
    loadingSession: 'Loading your reservation…',
    fallbackTitle: 'Enter Booking Code',
    fallbackSubtitle: 'Enter the 6-character code from your message and your check-in date.',
    codeLabel: 'Check-In Code',
    codePlaceholder: 'e.g. K7P-492',
    checkinDateLabel: 'Check-In Date',
    continueBtn: 'Continue',
    lookupError: 'Code or check-in date did not match. Please check your booking message.',
    expiredTitle: 'Check-In Link Unavailable',
    expiredSubtitle: 'This link has expired or is no longer active. Please message us via your booking platform.',
    emergencyLabel: 'Need help?',
    stayLabel: 'Stay',
    nightsSuffix: 'nights',
    guestsLabel: 'Guests (incl. children & infants)',
    addGuestBtn: 'Add Guest',
    removeGuestBtn: 'Remove',
    guestCardTitle: 'Guest',
    residencyLabel: 'Residency Status',
    residencyJp: 'Resident in Japan',
    residencyOverseas: 'Overseas Visitor',
    residencyJpHint: 'Address in Japan (no passport photo needed)',
    residencyOverseasHint: 'No address in Japan (passport required for non-Japanese)',
    nationalityLabel: 'Nationality',
    nationalityPlaceholder: 'e.g. Japan, Australia, Singapore',
    fullNameLabel: 'Full Name (as on ID / Passport)',
    fullNamePlaceholder: 'e.g. Taro Yamada',
    addressLabel: 'Residential Address',
    addressPlaceholder: 'Street, City, Country',
    contactLabel: 'Phone or Email',
    contactPlaceholder: '+81 90-1234-5678 or email',
    passportNoLabel: 'Passport Number',
    passportNoPlaceholder: 'e.g. E1234567A',
    passportPhotoLabel: 'Passport Photo Page (Image or PDF)',
    passportUploadBtn: 'Upload Photo or PDF',
    passportReplaceBtn: 'Replace File',
    passportUploading: 'Compressing & uploading…',
    passportUploaded: 'Uploaded',
    passportFramingHint: 'Flat surface, all 4 corners visible, avoid flash glare.',
    passportNotRequired: 'Passport copy not required for this guest.',
    reviewBtn: 'Review Details',
    reviewTitle: 'Review & Submit',
    reviewSubtitle: 'Confirm every guest matches their ID before submitting.',
    backToEditBtn: 'Back to Edit',
    submitBtn: 'Submit Check-In',
    submittingBtn: 'Submitting…',
    consentText: 'I confirm these details are accurate for Japan statutory guest registration (Ryokan-gyo Law) and consent to secure encrypted storage for the legally required 3-year period.',
    consentRequiredError: 'Please check the confirmation box before submitting.',
    completeTitle: 'Check-In Complete',
    completeBody: 'Thank you! Your guest registration has been securely received.',
    completeSubnote: 'Your self check-in access instructions will be sent via your booking platform message before arrival.',
    alreadySubmittedBadge: 'Registration Submitted',
    verifiedBadge: 'Registration Verified',
    submittedGuestsLabel: 'Registered guests',
    resubmitBtn: 'Update Details',
    verifiedLockNote: 'Already verified by host. Message us on your booking platform if changes are needed.',
    errNationality: 'Enter a valid nationality.',
    errFullName: 'Enter a valid full name.',
    errAddress: 'Enter a complete residential address (5+ characters).',
    errContact: 'Enter a valid phone number or email address.',
    errPassportNo: 'Enter a valid passport number (5–20 letters/digits).',
    errPassportFile: 'Please upload a passport photo or PDF.',
    errHeicUnsupported: 'This browser cannot read HEIC photos. Please take a new photo or upload a JPG, PNG, or PDF.',
    errFileTooLarge: 'File must be 8 MB or smaller.',
    errFileTooSmall: 'File appears empty or too small.',
    errFileType: 'Please select a photo (JPG, PNG, WebP) or PDF.',
    errBlankImage: 'Image could not be processed. Please retake or pick a smaller photo.',
    errUploadFailed: 'Upload failed. Please try again.',
    errSubmitFailed: 'Submission failed. Please review your details and try again.',
  },
  ja: {
    brandTitle: 'HOKKAIDO SEASONS',
    pageTitle: '事前チェックイン登録',
    trustBadge: '公式宿泊者登録・お支払い不要',
    noPaymentNote: 'この画面でクレジットカードや決済情報を求めることはありません。',
    legalBasisShort: '旅館業法第6条に基づく宿泊者名簿登録です。情報は暗号化して安全に保管されます。',
    webviewTip: 'アプリ内ブラウザで写真アップロードが進まない場合は、SafariまたはChromeで開いてください。',
    loadingSession: 'ご予約情報を読み込んでいます…',
    fallbackTitle: 'チェックインコード入力',
    fallbackSubtitle: 'メッセージに記載の6桁コードとチェックイン日を入力してください。',
    codeLabel: 'チェックインコード',
    codePlaceholder: '例: K7P-492',
    checkinDateLabel: 'チェックイン日',
    continueBtn: '次へ進む',
    lookupError: 'コードまたはチェックイン日が一致しません。ご予約メッセージをご確認ください。',
    expiredTitle: 'リンクが無効です',
    expiredSubtitle: 'このリンクは有効期限切れか無効です。予約サイトのメッセージよりご連絡ください。',
    emergencyLabel: 'お困りの際はこちら',
    stayLabel: 'ご宿泊日程',
    nightsSuffix: '泊',
    guestsLabel: 'ご宿泊人数（お子様・乳幼児含む）',
    addGuestBtn: '宿泊者を追加',
    removeGuestBtn: '削除',
    guestCardTitle: '宿泊者',
    residencyLabel: '居住区分',
    residencyJp: '日本国内在住',
    residencyOverseas: '海外在住',
    residencyJpHint: '日本国内に住所がある方（パスポート写真不要）',
    residencyOverseasHint: '日本国内に住所がない方（外国籍の方はパスポート必要）',
    nationalityLabel: '国籍',
    nationalityPlaceholder: '例: 日本、Australia',
    fullNameLabel: '氏名（身分証・パスポート表記）',
    fullNamePlaceholder: '例: 山田 太郎',
    addressLabel: '現住所',
    addressPlaceholder: '都道府県・市区町村・番地（または海外住所）',
    contactLabel: '電話番号またはメールアドレス',
    contactPlaceholder: '090-1234-5678 またはメール',
    passportNoLabel: '旅券（パスポート）番号',
    passportNoPlaceholder: '例: E1234567A',
    passportPhotoLabel: 'パスポート顔写真ページ（画像またはPDF）',
    passportUploadBtn: '写真またはPDFを選択',
    passportReplaceBtn: 'ファイルを変更',
    passportUploading: '圧縮・アップロード中…',
    passportUploaded: 'アップロード済み',
    passportFramingHint: '平らな場所に置き、四隅が映るように光の反射を避けて撮影してください。',
    passportNotRequired: 'この宿泊者様のパスポート提出は不要です。',
    reviewBtn: '入力内容を確認',
    reviewTitle: '入力内容の確認・送信',
    reviewSubtitle: '送信前にご入力内容にお間違いがないかご確認ください。',
    backToEditBtn: '修正する',
    submitBtn: '登録を送信する',
    submittingBtn: '送信中…',
    consentText: '旅館業法に基づく宿泊者名簿の記載内容に相違ないことを確認し、法定保存期間（3年間）の暗号化保管に同意します。',
    consentRequiredError: '送信前に同意チェックボックスにチェックを入れてください。',
    completeTitle: '事前チェックイン完了',
    completeBody: 'ご登録ありがとうございます。宿泊者情報を安全に受領いたしました。',
    completeSubnote: '入室方法・鍵のご案内は、ご到着前に予約サイトのメッセージにてお送りいたします。',
    alreadySubmittedBadge: '登録済み',
    verifiedBadge: '確認完了',
    submittedGuestsLabel: '登録済み宿泊者',
    resubmitBtn: '内容を修正して再送信',
    verifiedLockNote: '確認が完了しています。変更が必要な場合は予約サイトよりご連絡ください。',
    errNationality: '正しい国籍を入力してください。',
    errFullName: '正しい氏名を入力してください。',
    errAddress: '正しい現住所を入力してください（5文字以上）。',
    errContact: '有効な電話番号またはメールアドレスを入力してください。',
    errPassportNo: '正しいパスポート番号（英数字5〜20文字）を入力してください。',
    errPassportFile: 'パスポートの写真またはPDFをアップロードしてください。',
    errHeicUnsupported: 'このブラウザはHEIC形式に非対応です。新しく撮影するかJPG・PNG・PDFを選択してください。',
    errFileTooLarge: 'ファイルサイズは8MB以下にしてください。',
    errFileTooSmall: 'ファイルが空か小さすぎます。',
    errFileType: '画像（JPG・PNG・WebP）またはPDFを選択してください。',
    errBlankImage: '画像を処理できませんでした。撮り直すか別の写真をお試しください。',
    errUploadFailed: 'アップロードに失敗しました。もう一度お試しください。',
    errSubmitFailed: '送信に失敗しました。入力内容をご確認のうえ再度お試しください。',
  },
  'zh-TW': {
    brandTitle: 'HOKKAIDO SEASONS',
    pageTitle: '行前線上入住登記',
    trustBadge: '官方住客登記 · 無需付款',
    noPaymentNote: '本頁面絕不會要求信用卡或任何付款資訊。',
    legalBasisShort: '依日本《旅館業法》第6條規定辦理住客名冊登記，資料全程加密保護。',
    webviewTip: '若在訂房 App 內無法上傳照片，請點擊右上角以 Safari 或 Chrome 開啟。',
    loadingSession: '正在載入您的預訂資料…',
    fallbackTitle: '輸入入住登記碼',
    fallbackSubtitle: '請輸入訊息中的 6 碼登記碼與入住日期。',
    codeLabel: '入住登記碼',
    codePlaceholder: '例如：K7P-492',
    checkinDateLabel: '入住日期',
    continueBtn: '繼續',
    lookupError: '登記碼或入住日期不符，請再次核對您的預訂訊息。',
    expiredTitle: '登記連結已失效',
    expiredSubtitle: '此連結已過期或無效，請透過訂房平台訊息聯繫我們。',
    emergencyLabel: '需要協助？',
    stayLabel: '住宿日期',
    nightsSuffix: '晚',
    guestsLabel: '入住人數（含兒童與嬰幼兒）',
    addGuestBtn: '新增住客',
    removeGuestBtn: '移除',
    guestCardTitle: '住客',
    residencyLabel: '居住身分',
    residencyJp: '日本境內居民',
    residencyOverseas: '海外旅客',
    residencyJpHint: '於日本有住所者（免上傳護照照片）',
    residencyOverseasHint: '於日本無住所者（非日籍旅客需提供護照）',
    nationalityLabel: '國籍',
    nationalityPlaceholder: '例如：Taiwan, Hong Kong, Japan',
    fullNameLabel: '姓名（與證件／護照相同）',
    fullNamePlaceholder: '例如：Chen Mei-Ling',
    addressLabel: '居住地址',
    addressPlaceholder: '街道、城市、國家／地區',
    contactLabel: '電話或電子郵件',
    contactPlaceholder: '+886 912-345-678 或 Email',
    passportNoLabel: '護照號碼',
    passportNoPlaceholder: '例如：301234567',
    passportPhotoLabel: '護照個人資料頁（照片或 PDF）',
    passportUploadBtn: '上傳照片或 PDF',
    passportReplaceBtn: '更換檔案',
    passportUploading: '壓縮並上傳中…',
    passportUploaded: '已上傳',
    passportFramingHint: '請平放拍攝，完整露出四個邊角並避免反光。',
    passportNotRequired: '此位住客無需上傳護照影本。',
    reviewBtn: '核對資料',
    reviewTitle: '核對並送出',
    reviewSubtitle: '送出前請確認每位住客資料與證件一致。',
    backToEditBtn: '返回修改',
    submitBtn: '送出登記',
    submittingBtn: '送出中…',
    consentText: '本人確認以上資料正確無誤，並同意依日本旅館業法規定加密保存 3 年。',
    consentRequiredError: '送出前請勾選同意確認欄。',
    completeTitle: '行前登記完成',
    completeBody: '感謝您！我們已安全收到您的入住登記資料。',
    completeSubnote: '自助入住與門鎖密碼將於入住前透過訂房平台訊息發送給您。',
    alreadySubmittedBadge: '已完成登記',
    verifiedBadge: '已核驗完成',
    submittedGuestsLabel: '已登記住客',
    resubmitBtn: '修改並重新送出',
    verifiedLockNote: '資料已核驗完成，如需變更請透過訂房平台訊息聯繫房東。',
    errNationality: '請輸入正確的國籍。',
    errFullName: '請輸入正確的姓名。',
    errAddress: '請輸入完整的居住地址（至少 5 字元）。',
    errContact: '請輸入有效的電話號碼或電子郵件。',
    errPassportNo: '請輸入正確的護照號碼（5–20 位英數字）。',
    errPassportFile: '請上傳護照照片或 PDF。',
    errHeicUnsupported: '此瀏覽器不支援 HEIC 格式，請重新拍攝或上傳 JPG、PNG、PDF。',
    errFileTooLarge: '檔案大小不得超過 8 MB。',
    errFileTooSmall: '檔案為空或過小。',
    errFileType: '請選擇照片（JPG、PNG、WebP）或 PDF。',
    errBlankImage: '無法處理該圖片，請重新拍攝或選擇其他照片。',
    errUploadFailed: '上傳失敗，請重試。',
    errSubmitFailed: '送出失敗，請檢查資料後重試。',
  },
  'zh-CN': {
    brandTitle: 'HOKKAIDO SEASONS',
    pageTitle: '行前在线入住登记',
    trustBadge: '官方住客登记 · 无需付款',
    noPaymentNote: '本页面绝不会索取信用卡或任何付款信息。',
    legalBasisShort: '依据日本《旅馆业法》第6条办理住客名册登记，信息全程加密保管。',
    webviewTip: '如在预订 App 内无法上传照片，请使用 Safari 或 Chrome 浏览器打开此链接。',
    loadingSession: '正在加载您的预订信息…',
    fallbackTitle: '输入入住登记码',
    fallbackSubtitle: '请输入消息中的 6 位登记码和入住日期。',
    codeLabel: '入住登记码',
    codePlaceholder: '例如：K7P-492',
    checkinDateLabel: '入住日期',
    continueBtn: '继续',
    lookupError: '登记码或入住日期不匹配，请核对您的预订消息。',
    expiredTitle: '登记链接已失效',
    expiredSubtitle: '此链接已过期或无效，请通过预订平台消息联系我们。',
    emergencyLabel: '需要帮助？',
    stayLabel: '住宿日期',
    nightsSuffix: '晚',
    guestsLabel: '入住人数（含儿童及婴幼儿）',
    addGuestBtn: '添加住客',
    removeGuestBtn: '删除',
    guestCardTitle: '住客',
    residencyLabel: '居住身份',
    residencyJp: '日本境内居民',
    residencyOverseas: '海外旅客',
    residencyJpHint: '在日本有住所者（无需上传护照照片）',
    residencyOverseasHint: '在日本无住所者（非日籍旅客需提供护照）',
    nationalityLabel: '国籍',
    nationalityPlaceholder: '例如：China, Singapore, Japan',
    fullNameLabel: '姓名（与证件/护照一致）',
    fullNamePlaceholder: '例如：Wang Wei',
    addressLabel: '居住地址',
    addressPlaceholder: '街道、城市、国家/地区',
    contactLabel: '电话或电子邮箱',
    contactPlaceholder: '+86 138-0000-0000 或邮箱',
    passportNoLabel: '护照号码',
    passportNoPlaceholder: '例如：E12345678',
    passportPhotoLabel: '护照个人信息页（照片或 PDF）',
    passportUploadBtn: '上传照片或 PDF',
    passportReplaceBtn: '更换文件',
    passportUploading: '正在压缩并上传…',
    passportUploaded: '已上传',
    passportFramingHint: '请平放拍摄，完整露出四个边角并避免反光。',
    passportNotRequired: '该位住客无需上传护照复印件。',
    reviewBtn: '核对信息',
    reviewTitle: '核对并提交',
    reviewSubtitle: '提交前请确认每位住客信息与证件一致。',
    backToEditBtn: '返回修改',
    submitBtn: '提交登记',
    submittingBtn: '提交中…',
    consentText: '本人确认以上信息真实准确，同意依据日本旅馆业法规定加密保存 3 年。',
    consentRequiredError: '提交前请勾选同意确认框。',
    completeTitle: '行前登记已完成',
    completeBody: '感谢您！我们已安全收到您的入住登记信息。',
    completeSubnote: '自助入住及门锁密码将在入住前通过预订平台消息发送给您。',
    alreadySubmittedBadge: '已提交登记',
    verifiedBadge: '已核验完成',
    submittedGuestsLabel: '已登记住客',
    resubmitBtn: '修改并重新提交',
    verifiedLockNote: '信息已核验完成，如需修改请通过预订平台消息联系房东。',
    errNationality: '请输入有效的国籍。',
    errFullName: '请输入有效的姓名。',
    errAddress: '请输入完整的居住地址（至少 5 个字符）。',
    errContact: '请输入有效的电话号码或电子邮箱。',
    errPassportNo: '请输入有效的护照号码（5–20 位字母或数字）。',
    errPassportFile: '请上传护照照片或 PDF。',
    errHeicUnsupported: '当前浏览器不支持 HEIC 格式，请重新拍照或上传 JPG、PNG、PDF。',
    errFileTooLarge: '文件大小不能超过 8 MB。',
    errFileTooSmall: '文件为空或过小。',
    errFileType: '请选择照片（JPG、PNG、WebP）或 PDF。',
    errBlankImage: '无法处理该图片，请重新拍摄或选择其他照片。',
    errUploadFailed: '上传失败，请重试。',
    errSubmitFailed: '提交失败，请检查信息后重试。',
  },
  ko: {
    brandTitle: 'HOKKAIDO SEASONS',
    pageTitle: '사전 온라인 체크인',
    trustBadge: '공식 투숙객 등록 · 결제 불필요',
    noPaymentNote: '이 페이지에서는 카드 정보나 결제를 절대 요구하지 않습니다.',
    legalBasisShort: '일본 여관업법 제6조에 따른 숙박부 등록이며 모든 정보는 암호화되어 보관됩니다.',
    webviewTip: '예약 앱 브라우저에서 사진 업로드가 멈추면 Safari 또는 Chrome에서 열어주세요.',
    loadingSession: '예약 정보를 불러오는 중…',
    fallbackTitle: '체크인 코드 입력',
    fallbackSubtitle: '메시지로 받은 6자리 코드와 체크인 날짜를 입력해 주세요.',
    codeLabel: '체크인 코드',
    codePlaceholder: '예: K7P-492',
    checkinDateLabel: '체크인 날짜',
    continueBtn: '계속하기',
    lookupError: '코드 또는 체크인 날짜가 일치하지 않습니다. 예약 메시지를 확인해 주세요.',
    expiredTitle: '링크를 사용할 수 없습니다',
    expiredSubtitle: '이 링크는 만료되었거나 유효하지 않습니다. 예약 플랫폼 메시지로 문의해 주세요.',
    emergencyLabel: '도움이 필요하신가요?',
    stayLabel: '숙박 일정',
    nightsSuffix: '박',
    guestsLabel: '투숙 인원 (아동·유아 포함)',
    addGuestBtn: '투숙객 추가',
    removeGuestBtn: '삭제',
    guestCardTitle: '투숙객',
    residencyLabel: '거주 구분',
    residencyJp: '일본 거주자',
    residencyOverseas: '해외 방문객',
    residencyJpHint: '일본 내 주소지 보유 (여권 사진 불필요)',
    residencyOverseasHint: '일본 외 거주자 (외국 국적자는 여권 필수)',
    nationalityLabel: '국적',
    nationalityPlaceholder: '예: South Korea, Japan',
    fullNameLabel: '성명 (여권/신분증 표기)',
    fullNamePlaceholder: '예: KIM MINSU',
    addressLabel: '거주지 주소',
    addressPlaceholder: '도로명, 도시, 국가',
    contactLabel: '전화번호 또는 이메일',
    contactPlaceholder: '+82 10-1234-5678 또는 이메일',
    passportNoLabel: '여권 번호',
    passportNoPlaceholder: '예: M12345678',
    passportPhotoLabel: '여권 신원정보면 (사진 또는 PDF)',
    passportUploadBtn: '사진 또는 PDF 업로드',
    passportReplaceBtn: '파일 변경',
    passportUploading: '압축 및 업로드 중…',
    passportUploaded: '업로드 완료',
    passportFramingHint: '평평한 곳에 놓고 네 모서리가 모두 보이게 빛 반사를 피해 촬영해 주세요.',
    passportNotRequired: '이 투숙객은 여권 사본 제출이 필요하지 않습니다.',
    reviewBtn: '입력 내용 확인',
    reviewTitle: '확인 및 제출',
    reviewSubtitle: '제출 전 모든 투숙객 정보가 신분증과 일치하는지 확인해 주세요.',
    backToEditBtn: '수정하기',
    submitBtn: '체크인 제출',
    submittingBtn: '제출 중…',
    consentText: '일본 여관업법에 따른 숙박부 기재 내용이 정확함을 확인하며, 법정 보관 기간(3년) 동안 암호화 보관에 동의합니다.',
    consentRequiredError: '제출 전 동의 체크박스를 선택해 주세요.',
    completeTitle: '사전 체크인 완료',
    completeBody: '감사합니다! 투숙객 등록이 안전하게 접수되었습니다.',
    completeSubnote: '셀프 체크인 및 출입 안내는 도착 전 예약 플랫폼 메시지로 발송됩니다.',
    alreadySubmittedBadge: '등록 완료',
    verifiedBadge: '확인 완료',
    submittedGuestsLabel: '등록된 투숙객',
    resubmitBtn: '정보 수정 후 재제출',
    verifiedLockNote: '호스트 확인이 완료되었습니다. 변경이 필요하면 예약 플랫폼으로 연락해 주세요.',
    errNationality: '올바른 국적을 입력해 주세요.',
    errFullName: '올바른 성명을 입력해 주세요.',
    errAddress: '거주지 주소를 입력해 주세요 (5자 이상).',
    errContact: '유효한 전화번호 또는 이메일을 입력해 주세요.',
    errPassportNo: '올바른 여권 번호(영문·숫자 5~20자)를 입력해 주세요.',
    errPassportFile: '여권 사진 또는 PDF를 업로드해 주세요.',
    errHeicUnsupported: '이 브라우저는 HEIC 사진을 지원하지 않습니다. 새로 촬영하거나 JPG, PNG, PDF를 업로드해 주세요.',
    errFileTooLarge: '파일 크기는 8 MB 이하여야 합니다.',
    errFileTooSmall: '파일이 비어 있거나 너무 작습니다.',
    errFileType: '사진(JPG, PNG, WebP) 또는 PDF를 선택해 주세요.',
    errBlankImage: '이미지를 처리할 수 없습니다. 다시 촬영하거나 다른 사진을 선택해 주세요.',
    errUploadFailed: '업로드에 실패했습니다. 다시 시도해 주세요.',
    errSubmitFailed: '제출에 실패했습니다. 입력 내용을 확인 후 다시 시도해 주세요.',
  },
};

export function detectInitialLocale(browserLang?: string): CheckinLocale {
  const raw = String(browserLang || '').toLowerCase();
  if (raw.startsWith('ja')) return 'ja';
  if (raw.startsWith('zh-tw') || raw.startsWith('zh-hk') || raw.startsWith('zh-hant')) return 'zh-TW';
  if (raw.startsWith('zh')) return 'zh-CN';
  if (raw.startsWith('ko')) return 'ko';
  return 'en';
}
