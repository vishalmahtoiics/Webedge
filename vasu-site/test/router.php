<?php $p=parse_url($_SERVER['REQUEST_URI'],PHP_URL_PATH);$d=$_SERVER['DOCUMENT_ROOT'];
if(str_starts_with($p,'/api/')){require "$d/api.php";return;}
header("Content-Security-Policy: default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
if(is_dir("$d$p"))$p=rtrim($p,'/').'/index.html';$f="$d$p";if(!is_file($f)){http_response_code(404);return;}
header('Content-Type: '.(['html'=>'text/html','js'=>'text/javascript','css'=>'text/css','svg'=>'image/svg+xml'][pathinfo($f,PATHINFO_EXTENSION)]??'application/octet-stream'));readfile($f);
