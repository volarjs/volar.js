# baseline | volar-first | vue-first | both-unported | ported | clean | adapter
set -e
here=$(cd "$(dirname "$0")" && pwd)
v=$1
vue344() { sed -i 's#"@vue/language-core": "3.1.5"#"@vue/language-core": "3.4.4"#' package.json; node -e 'const fs=require("fs"),f="packages/unplugin-dts/package.json",q=JSON.parse(fs.readFileSync(f));(q.devDependencies??={})["@vue/language-core"]="3.4.4";if(process.argv[1])q.dependencies["@volar/typescript"]=process.argv[1];fs.writeFileSync(f,JSON.stringify(q,null,2))' "$1"; }
if [ "$v" = vue344 ]; then vue344 2.4.35; exit 0; fi
if [ "$v" = adapter344 ]; then git apply "$here"/adapter/*.patch; vue344; exit 0; fi
case $v in control|volar-2.4.*|baseline|volar-first|vue-first|both-unported) ;; *) for p in "$here/$v"/*.patch; do git apply -v "$p"; done ;; esac
# a change that has nothing to do with Volar, to see what installing again changes by itself
case $v in control) sed -i 's#"@types/semver": "[^"]*"#"@types/semver": "7.7.0"#' package.json ;; esac
case $v in volar-2.4.*) sed -i 's#"@volar/typescript": "[^"]*"#"@volar/typescript": "'${v#volar-}'"#' packages/unplugin-dts/package.json ;; esac
case $v in volar-first|both-unported) sed -i 's#"@volar/typescript": "[^"]*"#"@volar/typescript": "2.5.0-alpha.0"#' packages/unplugin-dts/package.json ;; esac
case $v in vue-first|both-unported|ported|clean)
  T=$(ls "$PWD"/../vue-pack/*.tgz) node -e '
    const fs=require("fs"),p=JSON.parse(fs.readFileSync("package.json"));
    p.devDependencies["@vue/language-core"]="file:"+process.env.T;
    fs.writeFileSync("package.json",JSON.stringify(p,null,2));
    const f="packages/unplugin-dts/package.json",q=JSON.parse(fs.readFileSync(f));
    (q.devDependencies??={})["@vue/language-core"]="file:"+process.env.T;
    fs.writeFileSync(f,JSON.stringify(q,null,2));' ;; esac
git diff --stat
