# ![Turnweave](../assets/turnweave.webp)

[English](../../README.md) · [Tiếng Việt](README.vi.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Português (BR)](README.pt-BR.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · **Türkçe**

**Claude Code’da başladığınız işi Codex’te sürdürün ve sonucu Claude’a geri taşıyın.** Her ajan kendi oturumunu, eklentilerini, kimlik bilgilerini ve izinlerini korur. Turnweave bir sonraki ajanın ihtiyaç duyduğu konuşmaları ve kararları aktarır.

[1.1.2](https://github.com/huang-ml/turnweave/releases/tag/v1.1.2) · Claude Code · Codex · Grok · Antigravity · OpenCode

## Kurulum

Kayıtlı bir Claude Code oturumunu sürdürmek için Codex’te oturum açın. Bu işlem için MCP gerekmez.

**macOS / Linux** · [Kurulum betiğini inceleyin](https://github.com/huang-ml/turnweave/blob/main/install.sh)

```bash
curl -fsSL https://raw.githubusercontent.com/huang-ml/turnweave/main/install.sh | bash
```

Betik, `sudo` kullanmadan komutu `~/.local/bin` dizinine kurar ve gerekirse Turnweave için ayrı bir Node.js kopyası indirir. Terminal `turnweave` komutunu bulamazsa ekrandaki `PATH` yönergelerini izleyin.

**Alternatif olarak npm kullanın**

CLI için Node.js 18.18 veya üzeri gerekir.

```bash
npm install --global turnweave@1.1.2
turnweave --version
```

## [Kurulumu kontrol etme](../site/health-checks.md)

Claude Code’u başlattığınız proje dizinini açın. `doctor` ayarlarınızı değiştirmeden kurulu ajanları, oturum açma durumunu, eklentileri ve oturum kayıtlarının okunabilirliğini kontrol eder.

```bash
turnweave doctor
```

`Available routes` altında `claude->codex` satırına bakın. `CONFIGURED` bu geçişin yerel kontrollerden geçtiğini gösterir. `turnweave doctor --deep` kullanılabilir her ajana gerçek bir soru gönderir ve kotanızdan harcayabilir.

Bir eklenti veya beceri eksikse `NOT CONFIGURED` görebilirsiniz. Bu durumda da `--no-import --dry-run` ile kayıtlı oturumu önizleyebilirsiniz.

## Etkileşimli oturum seçimi

Oturumu başlattığınız dizinde şu komutu çalıştırın.

```bash
turnweave session
```

`turnweave session claude` ile doğrudan Claude Code oturumlarını açın. Kimliğe, tarihe veya lane adına göre filtrelemek için `/`, listeyi yenilemek için `r` tuşuna basın. Codex’e ilk geçişte iki seçenek de mevcutsa `t` ile geçmişi içe aktarma ve yalnızca metin gönderme arasında geçiş yapabilirsiniz.

↑/↓ ve Enter ile sırasıyla ilk ajanı, oturumu ve devam etmek istediğiniz ajanı seçin. İlk mesajınızı görmek için `p`, geri dönmek için Esc, çıkmak için `q` tuşuna basın. Son kez Enter tuşuna bastığınızda ajan başlar.

## Kayıtlı bir oturumu Codex’te sürdürme

Projedeki Claude Code oturumlarını son güncellenen en üstte olacak şekilde listeleyin.

```bash
turnweave sessions claude
```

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

## [MCP gerekli mi?](../site/mcp.md)

Model Context Protocol (MCP), yapay zekâ uygulamalarının harici araçları çağırmasını sağlayan bir standarttır. İsteğe bağlı `turnweave-mcp` paketiyle uygulamalar bekleyen aktarımları kontrol edebilir ve desteklenen ajanları listeleyebilir. Kayıtlı metinlerde arama yapmak için `--allow-content` seçeneğini etkinleştirin.

## Kaynak koddan çalıştırma

macOS veya Linux üzerinde Git ile Node.js 20 veya daha yeni bir sürüm kullanın. Kullanacağınız ajanlarda oturum açın. Depoyu zaten klonladıysanız kök dizinde `npm ci --ignore-scripts` ile başlayın. `PATH` değişikliği yalnızca bu terminalde geçerlidir.

```bash
git clone https://github.com/huang-ml/turnweave.git
cd turnweave
npm ci --ignore-scripts
export PATH="$PWD/scripts:$PATH"
turnweave --version
```

---

[Kılavuzlar](../README.md) · [Aktarım](../site/handoffs.md) · [Gizlilik](../site/privacy.md) · [Sorun giderme](../site/troubleshooting.md) · [Katkıda bulunma](../DEVELOPMENT.md) · [MIT](../../LICENSE)
