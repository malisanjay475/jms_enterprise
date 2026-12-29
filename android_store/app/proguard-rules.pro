# kotlinx.serialization
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.**
-keepclassmembers class **$$serializer { *; }
-keepclasseswithmembers class com.jmsocean.store.** {
    kotlinx.serialization.KSerializer serializer(...);
}
