#!/bin/sh
# Makes the container answer as a Mac: the stand-ins at the paths of Apple's programs, the
# directories, the groups and the `sudo` settings of a Mac, and an administrator, `owner`.
set -eu

# Ubuntu's own, which the stand-ins of the same name call.
mkdir /opt/stand-in/ubuntu
for name in curl date stat; do
  mv "/usr/bin/$name" /opt/stand-in/ubuntu/
done
cd /opt/stand-in/bin
for name in caffeinate curl date dscl sntp stat sw_vers uname xcode-select; do
  ln -sf "$PWD/$name" "/usr/bin/$name"
done
ln -sf "$PWD/launchctl" /usr/bin/launchctl
ln -sf "$PWD/sysctl" /usr/sbin/sysctl
ln -sf bsdtar /usr/bin/tar

mkdir -p /Library/LaunchDaemons /Library/Logs /Users /private /var/db/dslocal
ln -s /etc /private/etc

# Group 0 of a Mac is wheel.
sed -i 's/^root:/wheel:/' /etc/group
echo 'admin:x:80:owner' >>/etc/group
echo 'owner:*:501:80::/Users/owner:/bin/bash' >>/etc/passwd
install -d -o 501 -g 80 /Users/owner

rm -f /etc/sudoers.d/*
cat >/etc/sudoers <<'EOF'
Defaults env_reset
Defaults !admin_flag
root ALL=(ALL) ALL
%admin ALL=(ALL) NOPASSWD: ALL
#includedir /private/etc/sudoers.d
EOF
visudo -cf /etc/sudoers

# Last, since this is the bash of the whole container from here on.
install -m 755 /opt/stand-in/bash /usr/bin/bash
