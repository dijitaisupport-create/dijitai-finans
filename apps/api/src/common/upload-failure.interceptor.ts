import { CallHandler, ExecutionContext, HttpException, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { Observable, catchError, from, mergeMap, throwError } from 'rxjs';
import { PrismaService } from './prisma.service';

/**
 * Paket 10.1 — başarısız dosya yüklemeleri sessiz kalmasın: dosya içeren (multipart) ve hata ile biten her istek,
 * ayrı bir işlemde denetim kaydına "document.upload_failed" olarak yazılır (yükleme işlemi geri alındığı için kendi
 * kaydı kalmaz). Kayıtta yalnız hata kodu, HTTP durumu, uç yolu (kimliksiz) ve bayt sayısı bulunur; dosya adı ve
 * içerik yazılmaz. Kullanıcı yanıtı değişmez: hata yine istemciye döner.
 */
@Injectable()
export class UploadFailureInterceptor implements NestInterceptor {
  private readonly log = new Logger('UploadFailure');
  constructor(private readonly db: PrismaService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest();
    const multipart = String(req.headers?.['content-type'] ?? '').startsWith('multipart/form-data');
    if (!multipart) return next.handle();
    return next.handle().pipe(
      catchError((err: unknown) => {
        const auth = req.auth as { tenantId: string; userId: string } | undefined;
        if (!auth?.tenantId) return throwError(() => err);
        const resp = err instanceof HttpException ? (err.getResponse() as { code?: string } | string) : null;
        const code = (resp && typeof resp === 'object' && resp.code) || (err instanceof HttpException ? `HTTP_${err.getStatus()}` : 'SERVER_ERROR');
        const route = String(req.route?.path ?? req.path ?? '').slice(0, 120);
        const bytes = Number(req.file?.size ?? req.headers?.['content-length'] ?? 0) || 0;
        const write = this.db
          .tx({ tenantId: auth.tenantId, userId: auth.userId }, (tx) =>
            tx.auditLog.create({ data: { tenantId: auth.tenantId, userId: auth.userId, action: 'document.upload_failed', entity: 'upload', data: { code, status: err instanceof HttpException ? err.getStatus() : 500, route, bytes } } }),
          )
          .catch((e: unknown) => this.log.warn(`Başarısız yükleme kaydı yazılamadı: ${(e as Error).message}`));
        return from(write).pipe(mergeMap(() => throwError(() => err)));
      }),
    );
  }
}
