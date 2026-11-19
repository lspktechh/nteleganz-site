<?php
// NT ELEGANZ — Product Social Metadata & OpenGraph Handler
// Garante que o compartilhamento de links de produtos em qualquer rede social
// (WhatsApp, Instagram, Facebook, Twitter/X, Telegram, iMessage, LinkedIn)
// exiba sempre a foto oficial do produto e seus dados completos, em vez do banner da loja.

$htmlPath = file_exists(__DIR__ . '/template.html') ? __DIR__ . '/template.html' : __DIR__ . '/index.html';
if (!file_exists($htmlPath)) {
    http_response_code(404);
    exit('Página não encontrada.');
}

$html = file_get_contents($htmlPath);

// 1. Extração robusta do parâmetro do produto
$productQuery = '';
if (!empty($_GET['p'])) {
    $productQuery = trim((string)$_GET['p']);
} elseif (!empty($_GET['id'])) {
    $productQuery = trim((string)$_GET['id']);
} elseif (!empty($_GET['slug'])) {
    $productQuery = trim((string)$_GET['slug']);
} elseif (!empty($_GET['product'])) {
    $productQuery = trim((string)$_GET['product']);
} elseif (!empty($_GET['code'])) {
    $productQuery = trim((string)$_GET['code']);
}

// Fallback de caminho caso a URL venha como /products/<slug> ou /products/<id>
if ($productQuery === '') {
    $uriPath = parse_url($_SERVER['REQUEST_URI'] ?? '', PHP_URL_PATH);
    if (preg_match('#/products/([^/?]+)#', $uriPath, $m)) {
        $c = trim($m[1]);
        if (!in_array($c, ['index.php', 'index.html', 'template.html'], true)) {
            $productQuery = $c;
        }
    }
}

function slugify($text) {
    $text = preg_replace('~[^\pL\d]+~u', '-', (string)$text);
    $text = iconv('utf-8', 'us-ascii//TRANSLIT', (string)$text);
    $text = preg_replace('~[^-\w]+~', '', (string)$text);
    $text = trim((string)$text, '-');
    $text = preg_replace('~-+~', '-', (string)$text);
    return strtolower((string)$text);
}

function getProductCleanSlug($p, $all) {
    $base = !empty($p['slug']) ? slugify($p['slug']) : slugify($p['name'] ?? '');
    if (empty($all) || count($all) <= 1) return $base;

    $duplicates = 0;
    foreach ($all as $item) {
        $itemBase = !empty($item['slug']) ? slugify($item['slug']) : slugify($item['name'] ?? '');
        if ($itemBase === $base) $duplicates++;
    }
    if ($duplicates <= 1) return $base;

    $color = (!empty($p['colors']) && is_array($p['colors']) && !empty($p['colors'][0])) ? slugify($p['colors'][0]) : '';
    $size = (!empty($p['sizes']) && is_array($p['sizes']) && !empty($p['sizes'][0])) ? slugify($p['sizes'][0]) : '';

    $candidate = $base;
    if ($color !== '' && $size !== '') $candidate = "{$base}-{$color}-{$size}";
    elseif ($color !== '') $candidate = "{$base}-{$color}";
    elseif ($size !== '') $candidate = "{$base}-{$size}";

    $sameCandidate = 0;
    foreach ($all as $item) {
        $itemBase = !empty($item['slug']) ? slugify($item['slug']) : slugify($item['name'] ?? '');
        $iColor = (!empty($item['colors']) && is_array($item['colors']) && !empty($item['colors'][0])) ? slugify($item['colors'][0]) : '';
        $iSize = (!empty($item['sizes']) && is_array($item['sizes']) && !empty($item['sizes'][0])) ? slugify($item['sizes'][0]) : '';
        $c = $itemBase;
        if ($iColor !== '' && $iSize !== '') $c = "{$itemBase}-{$iColor}-{$iSize}";
        elseif ($iColor !== '') $c = "{$itemBase}-{$iColor}";
        elseif ($iSize !== '') $c = "{$itemBase}-{$iSize}";
        if ($c === $candidate) $sameCandidate++;
    }

    if ($sameCandidate <= 1) return $candidate;

    $suffix = substr((string)($p['id'] ?? ''), -3);
    return $suffix !== '' ? "{$candidate}-{$suffix}" : $candidate;
}

function findProductInList(string $query, array $products): ?array {
    $qRaw = trim($query);
    $qLower = strtolower($qRaw);
    $qClean = preg_replace('/\.(jpe?g|png|webp|avif|html|php)$/i', '', $qLower);
    $qDecoded = urldecode($qClean);
    $qSlug = slugify($qDecoded);

    $candidates = array_unique(array_filter([
        $qLower,
        $qClean,
        $qDecoded,
        $qSlug
    ]));

    // 1. Match por ID exato
    foreach ($products as $p) {
        $pId = strtolower(trim((string)($p['id'] ?? '')));
        if ($pId !== '' && in_array($pId, $candidates, true)) {
            return $p;
        }
    }

    // 2. Match por Clean Slug
    foreach ($products as $p) {
        $clean = strtolower(getProductCleanSlug($p, $products));
        if ($clean !== '' && in_array($clean, $candidates, true)) {
            return $p;
        }
    }

    // 3. Match por Raw Slug
    foreach ($products as $p) {
        $slug = strtolower(trim((string)($p['slug'] ?? '')));
        if ($slug !== '' && in_array($slug, $candidates, true)) {
            return $p;
        }
    }

    // 4. Match por slug do nome
    foreach ($products as $p) {
        $nameSlug = slugify((string)($p['name'] ?? ''));
        if ($nameSlug !== '' && in_array($nameSlug, $candidates, true)) {
            return $p;
        }
    }

    // 5. Match por nome exato
    foreach ($products as $p) {
        $name = strtolower(trim((string)($p['name'] ?? '')));
        if ($name !== '' && in_array($name, $candidates, true)) {
            return $p;
        }
    }

    // 6. Match por sufixo de ID
    if (strlen($qClean) >= 4) {
        foreach ($products as $p) {
            $pId = strtolower(trim((string)($p['id'] ?? '')));
            if ($pId !== '' && (str_ends_with($pId, $qClean) || str_ends_with($pId, $qSlug))) {
                return $p;
            }
        }
    }

    return null;
}

if ($productQuery !== '') {
    $product = null;
    $allProducts = [];
    $dataPath = __DIR__ . '/../data/products.json';
    if (file_exists($dataPath)) {
        $json = @file_get_contents($dataPath);
        if ($json !== false) {
            $data = @json_decode($json, true);
            if (is_array($data) && isset($data['products']) && is_array($data['products'])) {
                $allProducts = $data['products'];
            }
        }
    }

    $product = findProductInList($productQuery, $allProducts);

    // Fallback na API da VPS se o produto não foi encontrado localmente
    if (!$product) {
        $ch = curl_init('https://137-131-233-254.sslip.io/nteleganz/api/products');
        if ($ch) {
            curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
            curl_setopt($ch, CURLOPT_HTTPHEADER, ['Accept: application/json']);
            curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 2);
            curl_setopt($ch, CURLOPT_TIMEOUT, 3);
            curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
            curl_setopt($ch, CURLOPT_SSL_VERIFYHOST, 0);
            $res = curl_exec($ch);
            $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
            curl_close($ch);
            if ($res !== false && $httpCode >= 200 && $httpCode < 400) {
                $vpsData = @json_decode($res, true);
                if (is_array($vpsData) && isset($vpsData['products']) && is_array($vpsData['products'])) {
                    $allProducts = $vpsData['products'];
                    $product = findProductInList($productQuery, $allProducts);
                }
            }
        }
    }

    if ($product && is_array($product)) {
        $name = htmlspecialchars($product['name'] ?? 'Produto', ENT_QUOTES, 'UTF-8');
        $brand = htmlspecialchars($product['brand'] ?? 'NT Eleganz', ENT_QUOTES, 'UTF-8');
        $title = "{$brand} — {$name} | NT Eleganz";
        $price = htmlspecialchars($product['price'] ?? '', ENT_QUOTES, 'UTF-8');
        $rawDesc = !empty($product['desc']) ? $product['desc'] : "{$name}, da {$brand}. Produto original e autenticado pela NT Eleganz.";
        $desc = htmlspecialchars($rawDesc, ENT_QUOTES, 'UTF-8');
        if ($price !== '') {
            $desc = "{$price} — {$desc}";
        }

        $cleanSlug = getProductCleanSlug($product, $allProducts);
        $productId = trim((string)($product['id'] ?? ''));
        $canonical = 'https://nteleganz.com.br/products/?p=' . urlencode($cleanSlug);

        // 1. Imagem direta do produto
        $directImg = $product['image'] ?? ($product['images'][0] ?? '');
        if ($directImg !== '') {
            if (strpos($directImg, 'http://') !== 0 && strpos($directImg, 'https://') !== 0) {
                $directImg = 'https://nteleganz.com.br/' . ltrim($directImg, '/');
            }
        } else {
            $directImg = 'https://nteleganz.com.br/assets/images/banner.webp';
        }

        // 2. URL de foto compatível com WhatsApp / Redes Sociais (JPEG via endpoint /foto/)
        // O endpoint /foto/{slug}.jpg converte dinamicamente a foto da peça para JPEG
        // com Content-Type: image/jpeg e tamanho inferior a 150KB, garantindo 100% de
        // compatibilidade de preview no WhatsApp (Android, iOS, Web, Desktop), Facebook,
        // Instagram, Twitter/X, Telegram, iMessage e LinkedIn.
        $photoIdentifier = $cleanSlug !== '' ? $cleanSlug : ($productId !== '' ? $productId : '');
        $jpegPhotoUrl = $photoIdentifier !== '' ? "https://nteleganz.com.br/foto/{$photoIdentifier}.jpg" : $directImg;

        $directImgEscaped = htmlspecialchars($directImg, ENT_QUOTES, 'UTF-8');
        $jpegPhotoEscaped = htmlspecialchars($jpegPhotoUrl, ENT_QUOTES, 'UTF-8');

        // Substitui og:image pelo bloco completo com JPEG prioritário e WebP como alternativa
        $ogTags = '<meta property="og:image" content="' . $jpegPhotoEscaped . '" />' . "\n"
                . '  <meta property="og:image:secure_url" content="' . $jpegPhotoEscaped . '" />' . "\n"
                . '  <meta property="og:image:type" content="image/jpeg" />' . "\n"
                . '  <meta property="og:image:width" content="800" />' . "\n"
                . '  <meta property="og:image:height" content="800" />' . "\n"
                . '  <meta property="og:image:alt" content="' . $title . '" />' . "\n"
                . '  <meta property="og:image" content="' . $directImgEscaped . '" />' . "\n"
                . '  <meta property="og:image:secure_url" content="' . $directImgEscaped . '" />' . "\n"
                . '  <meta property="og:image:type" content="image/webp" />' . "\n"
                . '  <meta property="og:image:width" content="800" />' . "\n"
                . '  <meta property="og:image:height" content="800" />';

        $html = preg_replace('/<meta\s+property=["\']og:image["\']\s+content=["\'][^"\']*["\']\s*\/?>/i', $ogTags, $html, 1);
        $html = preg_replace('/<meta\s+name=["\']twitter:image["\']\s+content=["\'][^"\']*["\']\s*\/?>/i', '<meta name="twitter:image" content="' . $jpegPhotoEscaped . '" />' . "\n" . '  <meta name="twitter:image:alt" content="' . $title . '" />', $html, 1);

        $html = preg_replace('/<title[^>]*>.*?<\/title>/i', "<title id=\"page-title\">{$title}</title>", $html, 1);
        $html = preg_replace('/<meta\s+property=["\']og:title["\']\s+content=["\'][^"\']*["\']\s*\/?>/i', '<meta property="og:title" content="' . $title . '" />', $html, 1);
        $html = preg_replace('/<meta\s+name=["\']twitter:title["\']\s+content=["\'][^"\']*["\']\s*\/?>/i', '<meta name="twitter:title" content="' . $title . '" />', $html, 1);
        $html = preg_replace('/<meta\s+name=["\']description["\']\s+id=["\']page-desc["\']\s+content=["\'][^"\']*["\']\s*\/?>/i', '<meta name="description" id="page-desc" content="' . $desc . '" />', $html, 1);
        $html = preg_replace('/<meta\s+property=["\']og:description["\']\s+content=["\'][^"\']*["\']\s*\/?>/i', '<meta property="og:description" content="' . $desc . '" />', $html, 1);
        $html = preg_replace('/<meta\s+name=["\']twitter:description["\']\s+content=["\'][^"\']*["\']\s*\/?>/i', '<meta name="twitter:description" content="' . $desc . '" />', $html, 1);
        $html = preg_replace('/<meta\s+property=["\']og:url["\']\s+content=["\'][^"\']*["\']\s*\/?>/i', '<meta property="og:url" content="' . $canonical . '" />', $html, 1);
        $html = preg_replace('/<link\s+rel=["\']canonical["\']\s+href=["\'][^"\']*["\']\s*\/?>/i', '<link rel="canonical" href="' . $canonical . '" />', $html, 1);

        // Atualiza os dados estruturados do Schema.org
        $schemaData = [
            '@context' => 'https://schema.org',
            '@type' => 'Product',
            'name' => html_entity_decode((string)($product['name'] ?? ''), ENT_QUOTES, 'UTF-8'),
            'description' => html_entity_decode($rawDesc, ENT_QUOTES, 'UTF-8'),
            'image' => array_values(array_filter([$jpegPhotoUrl, $directImg])),
            'brand' => [
                '@type' => 'Brand',
                'name' => html_entity_decode((string)($product['brand'] ?? 'NT Eleganz'), ENT_QUOTES, 'UTF-8')
            ],
            'offers' => [
                '@type' => 'Offer',
                'url' => $canonical,
                'priceCurrency' => 'BRL',
                'price' => (float)preg_replace('/[^\d.]/', '', str_replace(',', '.', (string)($product['price'] ?? '0'))),
                'availability' => ($product['active'] ?? true) && ($product['available'] ?? true)
                    ? 'https://schema.org/InStock'
                    : 'https://schema.org/OutOfStock'
            ]
        ];
        $schemaJson = json_encode($schemaData, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        if ($schemaJson) {
            $html = preg_replace('/<script id="product-schema"[^>]*>.*?<\/script>/s', '<script id="product-schema" type="application/ld+json">' . $schemaJson . '</script>', $html, 1);
        }
    }
}

// Fallback de segurança para URL absoluta se nenhuma peça for encontrada
$html = str_replace(
    '<meta property="og:image" content="/assets/images/banner.webp" />',
    '<meta property="og:image" content="https://nteleganz.com.br/assets/images/banner.webp" />',
    $html
);
$html = str_replace(
    '<meta name="twitter:image" content="/assets/images/banner.webp" />',
    '<meta name="twitter:image" content="https://nteleganz.com.br/assets/images/banner.webp" />',
    $html
);

header('Content-Type: text/html; charset=UTF-8');
echo $html;
