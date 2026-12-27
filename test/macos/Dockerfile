# A Linux container that answers as a Mac does, for the runs of `run.sh`, which builds and starts it.
# Its stand-ins say what Apple's manual pages say, which is not proof of what a Mac does.
FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09 AS bash
RUN apt-get update \
  && apt-get install --yes --no-install-recommends \
    bison ca-certificates curl gcc libc6-dev make
WORKDIR /build
# The bash of every Mac. The parser in the archive is older than its grammar, hence bison.
RUN curl --fail --silent --show-error --location --retry 5 --output bash.tar.gz \
    https://ftp.gnu.org/gnu/bash/bash-3.2.57.tar.gz \
  && echo '3fa9daf85ebf35068f090ce51283ddeeb3c75eb5bc70b1a4a7cb05868bfe06a4  bash.tar.gz' | sha256sum -c \
  && tar -xzf bash.tar.gz --strip-components=1 \
  && CFLAGS='-O1 -std=gnu89 -w' ./configure --without-bash-malloc --disable-nls >/dev/null \
  && make >/dev/null \
  && ./bash --version

FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09 AS mac
RUN apt-get update \
  && apt-get install --yes --no-install-recommends \
    ca-certificates curl git libarchive-tools original-awk perl procps python3 sudo \
  && update-alternatives --set awk /usr/bin/original-awk \
  && rm -rf /var/lib/apt/lists/*

# The Node that the release pins, as Linux has it.
COPY deploy/pins.json /opt/stand-in/pins.json
COPY test/macos/node.sh test/macos/as-mac.cjs /opt/stand-in/
RUN /bin/sh /opt/stand-in/node.sh

# The programs whose Mac form is another than Ubuntu's, with Ubuntu's own put out of the way.
COPY test/macos/stand-ins /opt/stand-in/bin
COPY --from=bash /build/bash /opt/stand-in/bash
COPY test/macos/host.sh /opt/stand-in/
RUN /bin/sh /opt/stand-in/host.sh

COPY --chown=501:80 . /Users/owner/bumbo
RUN /bin/sh /Users/owner/bumbo/test/macos/checkout.sh

USER root
WORKDIR /Users/owner/bumbo
ENTRYPOINT ["/opt/stand-in/bin/launchd"]
