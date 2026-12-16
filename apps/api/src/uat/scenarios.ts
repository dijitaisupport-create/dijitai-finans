/**
 * Gerçek kullanıcı kabul testi senaryoları (Paket 06/A7). Hedef kullanıcıya gerçekçi görev verilir, yönlendirmeden
 * gözlenir; gözlemci her adımın sonucunu, süresini, yardım ihtiyacını ve hata sayısını kaydeder. Adımlar ekran
 * adlarıyla yazılır; tutar ve isimler test eden kişinin kendi pilot verisidir (sentetik veri canlıya girilmez).
 */
export interface UatStep {
  key: string;
  task: string;
  expected: string;
  href?: string;
}
export interface UatScenario {
  key: string;
  title: string;
  role: 'BRANCH_STAFF' | 'FINANCE_STAFF' | 'CENTER_ADMIN' | 'OWNER';
  goal: string;
  /** Kayıt oluşturan senaryo: canlıda yalnız gerçek iş kaydıyla uygulanır, deneme kaydı girilmez */
  createsRecords: boolean;
  steps: UatStep[];
}

export const UAT_SCENARIOS: UatScenario[] = [
  {
    key: 'branch-day',
    title: 'Şube günü: vardiya, masraf, gün sonu',
    role: 'BRANCH_STAFF',
    goal: 'Şube personeli yardım almadan vardiyayı açar, bir masraf girer, merkeze nakit gönderir ve günü kapatır.',
    createsRecords: true,
    steps: [
      { key: 'login', task: 'Şube QR bağlantısıyla kendi hesabınızla girin.', expected: 'Şube paneli açılır; merkez ekranları görünmez.', href: '/sube' },
      { key: 'open', task: 'Kasadaki parayı sayıp vardiyayı açın.', expected: 'Vardiya açık görünür; beklenen tutar gösterilmez.', href: '/sube' },
      { key: 'expense', task: 'Fişli bir şube masrafı girin (fotoğrafla).', expected: 'Masraf "merkez onayı bekliyor" olarak listelenir (pilotta kendiliğinden onay kapalı).', href: '/sube' },
      { key: 'remit', task: 'Merkeze gönderdiğiniz nakdi bildirin.', expected: 'Gönderim "merkez teslim almadı" olarak görünür.', href: '/sube' },
      { key: 'close', task: 'Gün sonunu yapın: kasayı sayın, Z raporu ve kart toplamını girin.', expected: '"Gün sonu kaydedildi"; satış merkez onayına gider.', href: '/sube' },
    ],
  },
  {
    key: 'center-approvals',
    title: 'Merkez onayları: masraf, gün sonu, nakit teslimi, kasa farkı',
    role: 'CENTER_ADMIN',
    goal: 'Merkez yöneticisi şubenin bekleyen kayıtlarını doğru gerekçeyle sonuçlandırır.',
    createsRecords: true,
    steps: [
      { key: 'expense', task: 'Şube onaylarında bekleyen masrafı inceleyip onaylayın veya gerekçeyle reddedin.', expected: 'Onaylanan masraf deftere yazılır; reddedilen yazılmaz.', href: '/sube-onaylari' },
      { key: 'day', task: 'Gün sonu ve nakit ekranında satışları yazın.', expected: 'Satış iş gününe yazılır; tahmini sayım farkı görünür.', href: '/sube-gun-sonlari' },
      { key: 'remit', task: 'Merkeze gelen nakdi sayıp teslim alın.', expected: 'Teslim iç transfer olarak yazılır; fark varsa incelemeye düşer.', href: '/sube-gun-sonlari' },
      { key: 'count', task: 'Kontrol ve mutabakat ekranında onay bekleyen kasa farkını onaylayın veya reddedin.', expected: 'Onayda fark sayım gününe yazılır; retle deftere bir şey yazılmaz.', href: '/mutabakat' },
      { key: 'panel', task: 'Grup Finans Panelinde veri tamlığı kartını kontrol edin.', expected: 'Bekleyen onay kalmadıysa sonuç "geçici" nedeni olarak onay görünmez.', href: '/panel' },
    ],
  },
  {
    key: 'finance-entry',
    title: 'Finans çalışanı: banka ekstresi ve ödeme',
    role: 'FINANCE_STAFF',
    goal: 'Finans çalışanı ekstreyi aktarır, satırları sınıflar ve bir tedarikçi ödemesini kaydeder.',
    createsRecords: true,
    steps: [
      { key: 'import', task: 'Banka ekstresi dosyasını yükleyin ve ön izlemeyi inceleyin.', expected: 'Hatalı satırlar ayrı gösterilir; aynı dosya ikinci kez hareket üretmez.', href: '/aktarim' },
      { key: 'classify', task: 'Satırları türlerine ayırıp aktarımı onaylayın.', expected: 'Transfer satırları gelir/gider oluşturmaz.', href: '/aktarim' },
      { key: 'pay', task: 'Ödenecekler ekranından bir faturayı kısmi ödeyin.', expected: 'Kalan tutar doğru görünür.', href: '/odenecekler' },
    ],
  },
  {
    key: 'owner-read',
    title: 'Patron: özet okuma',
    role: 'OWNER',
    goal: 'Patron yalnız Patron Özetini kullanarak dönemin sonucunu ve nakdi söyleyebilir.',
    createsRecords: false,
    steps: [
      { key: 'login', task: 'Kendi hesabınızla girin.', expected: 'Doğrudan Patron Özeti açılır.', href: '/ozet' },
      { key: 'read', task: 'Bu ayın gelirini, gider ve maliyetini, sonucunu ve kullanılabilir nakdi söyleyin.', expected: 'Doğru rakamlar okunur; "geçici" işareti anlaşılır.', href: '/ozet' },
      { key: 'compare', task: 'Geçen aya göre değişimi ve en iyi işletmeyi bulun.', expected: 'Karşılaştırma ve işletme performansı bulunur; ayrıntı kaydı açılamaz.', href: '/ozet' },
    ],
  },
  {
    key: 'ai-findings',
    title: 'Dijitai AI: bulguları okuma ve sonuçlandırma',
    role: 'CENTER_ADMIN',
    goal: 'Yönetici en önemli bulguları anlar, birini sorumluya atar ve birini hatalı tespit olarak kapatır.',
    createsRecords: false,
    steps: [
      { key: 'home', task: 'Dijitai AI ana ekranında en önemli bulguları okuyun.', expected: 'En çok 5 öncelikli bulgu; her birinde etki ve önerilen işlem.', href: '/ai' },
      { key: 'detail', task: 'Bir bulgunun hesaplama yöntemini ve kaynak kayıtlarını açın.', expected: 'Kaynak ekrana bağlantı çalışır.', href: '/ai/bulgular' },
      { key: 'assign', task: 'Bir bulguyu sorumluya atayın.', expected: 'Durum "görev atandı" olur, çözüm geçmişine yazılır.', href: '/ai/bulgular' },
      { key: 'ask', task: 'Finans Asistanına "Bugün toplam ne kadar paramız var?" diye sorun.', expected: 'Yanıtta dönem, kapsam, güncellik ve kaynak ekran bağlantısı vardır.', href: '/ai/asistan' },
    ],
  },
];

export const scenarioOf = (key: string) => UAT_SCENARIOS.find((s) => s.key === key) ?? null;
