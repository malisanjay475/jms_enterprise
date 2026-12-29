# Voice calls: WebRTC's native code finds these Java classes by name.
-keep class org.webrtc.** { *; }

# Crash reports (CrashNote): keep line numbers, and turn renamed classes back into real
# names with the mapping.txt of the same build (CI artifact jms-chat-mapping).
-keepattributes SourceFile, LineNumberTable
-renamesourcefileattribute SourceFile

# kotlinx.serialization models
-keepattributes *Annotation*, InnerClasses
-keep,includedescriptorclasses class com.jmsocean.chat.data.**$$serializer { *; }
-keepclassmembers class com.jmsocean.chat.data.** { *** Companion; kotlinx.serialization.KSerializer serializer(...); }
