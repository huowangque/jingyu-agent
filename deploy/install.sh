#!/usr/bin/env sh
# Optional system-wide installation from a prebuilt Linux archive.
set -eu
cd "$(dirname "$0")/.."
if [ "$(id -u)" -ne 0 ]; then echo '请使用 sudo 运行此安装脚本。' >&2; exit 1; fi
if [ ! -x ./xiaojing ] || [ ! -f deploy/xiaojing.service ]; then echo '请从解压后的 Linux 发布包运行。' >&2; exit 1; fi
if [ ! -d /run/systemd/system ]; then echo '当前系统未运行 systemd，可以直接使用 ./xiaojing。' >&2; exit 1; fi
./xiaojing -version
if ! getent group xiaojing >/dev/null; then groupadd --system xiaojing; fi
if ! id xiaojing >/dev/null 2>&1; then
    useradd --system --gid xiaojing --home-dir /var/lib/xiaojing --shell /usr/sbin/nologin xiaojing
fi
install -d -m 0700 -o xiaojing -g xiaojing /var/lib/xiaojing
install -d -m 0750 -o root -g xiaojing /etc/xiaojing
install -d -m 0755 /usr/local/bin
unit=/etc/systemd/system/xiaojing.service
if [ -f "$unit" ] && ! cmp -s deploy/xiaojing.service "$unit"; then
    echo '现有服务配置与发布包不同，已保留原配置。请核对差异后自行更新。' >&2
    exit 1
fi
install -m 0644 deploy/xiaojing.service "$unit"
if [ -f /usr/local/bin/xiaojing ]; then
    cp -p /usr/local/bin/xiaojing /usr/local/bin/xiaojing.previous
fi
install -m 0755 ./xiaojing /usr/local/bin/xiaojing.new
mv -f /usr/local/bin/xiaojing.new /usr/local/bin/xiaojing
systemctl daemon-reload
systemctl enable xiaojing.service
systemctl restart xiaojing.service
systemctl is-active xiaojing.service
echo '服务已启动。默认只监听本机 3981 端口。'
echo '首次登录所需的配对令牌位于 /var/lib/xiaojing/access.token。请通过 HTTPS 或 SSH 隧道访问。'
