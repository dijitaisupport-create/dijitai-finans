/** Merkez işlem izinleri (Kullanıcılar ekranı ve personel kartından hesap açma ortak listesi) */
export type Perm = 'approve' | 'payroll' | 'import' | 'period_close' | 'manage_users' | 'documents' | 'informal_cash' | 'partners' | 'branch_manager' | 'branch_cash';

export const PERMS: { id: Perm; label: string; hint: string }[] = [
  { id: 'import', label: 'İçe aktarma', hint: 'CSV/Excel ve e-Fatura yükleme, onaylı aktarım' },
  { id: 'approve', label: 'Onay', hint: 'Grup içi transfer doğrulama, inceleme kapatma' },
  { id: 'documents', label: 'Belgeler', hint: 'Fatura ve dekont ekleme, görüntüleme, eksik belge listesi' },
  { id: 'payroll', label: 'Bordro', hint: 'Maaş tutarlarını görme, personel kartı, maaş ödemesi' },
  { id: 'period_close', label: 'Dönem kapanışı', hint: 'Ayı kilitleme' },
  { id: 'informal_cash', label: 'Belgesiz kasalar', hint: 'Faturasız nakit kasalarının defteri, hareketleri ve kayıt girişi' },
  { id: 'partners', label: 'Ortaklar ve sermaye', hint: 'Ortak kartları, sermaye, ortak cari ve kâr dağıtımı' },
];
export const PERM_LABEL = Object.fromEntries(PERMS.map((p) => [p.id, p.label])) as Record<Perm, string>;
