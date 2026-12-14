# ![Turnweave](../assets/turnweave.webp)

[English](../../README.md) · [Tiếng Việt](README.vi.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Português (BR)](README.pt-BR.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · **Türkçe**

**Claude Code’da başladığınız işi Codex’te sürdürün ve sonucu Claude’a geri taşıyın.** Her ajan kendi oturumunu, eklentilerini, kimlik bilgilerini ve izinlerini korur. Turnweave bir sonraki ajanın ihtiyaç duyduğu konuşmaları ve kararları aktarır.

[1.0.0](https://github.com/huang-ml/turnweave/releases/tag/v1.0.0) · Claude Code · Codex · Grok · Antigravity · OpenCode

## Kurulum

Node.js 20 veya daha yeni bir sürüm kullanın. İsteğe bağlı MCP sunucusu için CLI ile birlikte `turnweave-mcp@1.0.0` paketini kurun.

```bash
npm install --global turnweave@1.0.0
turnweave --version
```

## Kaynak koddan çalıştırma

macOS veya Linux üzerinde Git ile Node.js 20 veya daha yeni bir sürüm kullanın. Kullanacağınız ajanlarda oturum açın. Depoyu zaten klonladıysanız kök dizinde `npm ci` ile başlayın. `PATH` değişikliği yalnızca bu terminalde geçerlidir.

```bash
git clone https://github.com/huang-ml/turnweave.git
cd turnweave
npm ci --ignore-scripts
export PATH="$PWD/scripts:$PATH"
turnweave doctor
```

Aynı terminalde Claude Code’u ilk açtığınız proje dizinine geçin. Oturumlar son güncelleme zamanına göre en yeniden en eskiye sıralanır.

```bash
turnweave sessions claude
```

## Kayıtlı bir oturumu Codex’te sürdürme

`UUID` yerine oturum kimliğinin tamamını yazın. Önizleme, oturumları bağlamadan ve Codex’i açmadan konuşma kaydını okur.

```bash
session_id='UUID'
turnweave handoff codex --from claude --session "$session_id" --no-import --dry-run
```

Önizlemeyi inceleyin. Codex’in henüz commit etmediğiniz değişiklikleri de görebilmesi için aşağıdaki komutu aynı dizinde çalıştırın.

```bash
turnweave handoff codex --from claude --session "$session_id" --no-import && turnweave codex
```

- **`--no-import`** Codex’i sınırlı uzunlukta bir istemle başlatır ve çıkarılan tam metnin yolunu verir. İlk geçişte OpenAI’ın resmî içe aktarma eklentisini kullanmak için bu seçeneği iki komuttan da kaldırın.
- **`--include-memory`** Claude projesinin `MEMORY.md` dosyasını yalnızca bu aktarıma ekler. Önce dosyayı inceleyin. İçerik işlem argümanlarında, yerel kontrol noktalarında ve alıcı ajanın sağlayıcısına gönderilen isteklerde görünebilir.

## [Proje talimatları](../site/project-context.md)

Geçişten önce dosyaları inceleyin. Talimatları ve eşleşen kuralları eklemek için `--include-project` ile `--from claude` kullanın. Her dosya için `--path` seçeneğini tekrarlayın. İlk yerel içe aktarma eski araç çıktılarını içerebilir. Yalnızca metin aktarmak için `--no-import` kullanın.

```bash
turnweave context scan claude
turnweave context diff claude codex --path src/main.ts
```

## Ajan içinden geçiş yapma

Kancaları ve becerileri yüklemeden önce gözden geçirmek için `turnweave doctor --fix` komutunu çalıştırın. `turnweave claude` ile başlayın, Claude Code’da `/turnweave codex` yazın ve Codex’ten dönmek için `$turnweave claude` kullanın. Her çalışma hattı (lane) ajan başına bir oturum bağlar.

---

[Kılavuzlar](../README.md) · [Aktarım](../site/handoffs.md) · [Gizlilik](../site/privacy.md) · [Sorun giderme](../site/troubleshooting.md) · [Katkıda bulunma](../DEVELOPMENT.md) · [MIT](../../LICENSE)
